// Free stakes end to end on a local chain (anvil), against the real contracts
// and an in-memory database: the gift is sent only with a signed stake, once,
// only in a founders room, and always ends up accounted for.
// Skipped unless ANVIL_URL is set.

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPublicClient, createTestClient, createWalletClient, http, parseEther, type Address, type Hex, type PrivateKeyAccount, type PublicClient } from "viem";
import { foundry } from "viem/chains";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { PERMIT2_ADDRESS, setChainConfigForTests, type ChainConfig } from "../chain/config.ts";
import { MemoryQueueStore } from "../chain/queue-store.ts";
import { createPayload, joinTerms, newRoomTerms, prepareElysium, recoverElysiumStakes, setQueueStoreForTests, submitElysium } from "../chain/stake-flow.ts";
import { readPosition, usdcCents, type RoomTerms } from "../chain/stakes.ts";
import { signStakeDraft } from "../chain/sign-stake.ts";
import { MemoryAdmin } from "../chain/testing/memory-admin.ts";
import { draftSend, sendDraftToJson, sendMessages } from "../chain/sends.ts";
import { submitSend } from "../chain/send-flow.ts";
import { GIFT_HOLD, giftHold } from "./hold.ts";
import { activeGift, fundGift, recoverGifts, settleGift } from "./gifts.ts";

const URL = process.env.ANVIL_URL;
const root = new globalThis.URL("../../../", import.meta.url);
const artifact = (name: string) => JSON.parse(readFileSync(new globalThis.URL(`contracts/out/${name}.sol/${name}.json`, root), "utf8")) as { abi: unknown[]; bytecode: { object: Hex } };
type Admin = Parameters<typeof submitElysium>[0];
type Row = Record<string, unknown>;
interface User {
  id: string;
  account: PrivateKeyAccount;
}

describe("free stakes", { skip: !URL && "ANVIL_URL not set" }, () => {
  const transport = http(URL);
  const reader = createPublicClient({ chain: foundry, transport }) as PublicClient;
  const test = createTestClient({ chain: foundry, mode: "anvil", transport });
  const owner = privateKeyToAccount(generatePrivateKey());
  const keys = { RELAYER: generatePrivateKey(), RESOLVER: generatePrivateKey(), WELCOME: generatePrivateKey() };
  const welcome = privateKeyToAccount(keys.WELCOME).address;
  const store = new MemoryQueueStore();
  const db = new MemoryAdmin();
  const admin = db as unknown as Admin;
  let cfg: ChainConfig;
  const realNow = Date.now.bind(Date);
  let offset = 0;

  const send = async (fn: string, args: unknown[]) => {
    const w = createWalletClient({ account: owner, chain: foundry, transport });
    await reader.waitForTransactionReceipt({ hash: await w.writeContract({ address: cfg.usdc, abi: artifact("TestUSDC").abi, functionName: fn, args }) });
  };
  const mint = (to: Address, cents: number) => send("mint", [to, BigInt(cents) * BigInt(10_000)]);
  const usdc = (a: Address) => usdcCents(reader, cfg, a);
  async function deploy(name: string, args: unknown[]): Promise<Address> {
    const a = artifact(name);
    const w = createWalletClient({ account: owner, chain: foundry, transport });
    return (await reader.waitForTransactionReceipt({ hash: await w.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args }) })).contractAddress!;
  }
  async function newUser(cents: number): Promise<User> {
    const account = privateKeyToAccount(generatePrivateKey());
    if (cents) await mint(account.address, cents);
    const id = crypto.randomUUID();
    db.rows("profiles").push({ id, evm_wallet_address: account.address });
    return { id, account };
  }
  const giftRow = (id: string) => db.rows("stake_gifts").find((g) => g.id === id)!;
  function give(user: User, over: Row = {}): string {
    const id = crypto.randomUUID();
    db.rows("stake_gifts").push({ id, user_id: user.id, cents: 100, chain_id: foundry.id, status: "ready", expires_at: new Date(Date.now() + 5 * 86_400_000).toISOString(), opened_at: null, attempts: 0, intent_id: null, room_id: null, tx_hash: null, updated_at: new Date(Date.now()).toISOString(), ...over });
    return id;
  }
  async function signed(user: User, kind: "create" | "join", terms: RoomTerms, payload: Row) {
    const prep = await prepareElysium(user.account.address, terms);
    const intent = { id: crypto.randomUUID(), user_id: user.id, kind, room_id: kind === "join" ? terms.roomUuid : null, payload, side: terms.side, amount_cents: terms.amountCents, wallet_address: user.account.address, message_base64: prep.messageBase64, status: "submitted", error: null, tx_signature: null, created_at: new Date(Date.now()).toISOString() };
    db.rows("stake_intents").push(intent);
    const sigs = await signStakeDraft(JSON.parse(JSON.stringify(prep.draftJson)), { side: terms.side, amountCents: terms.amountCents, signer: user.account.address }, (d) => user.account.signTypedData(d));
    return { intent, sigs };
  }
  async function room(founders = true): Promise<string> {
    const host = await newUser(1_000);
    const kickoff = new Date(Date.now() + 3_600_000).toISOString();
    const terms = newRoomTerms(host.account.address, kickoff, 300, 200, "yes", 100);
    const s = await signed(host, "create", terms, createPayload(terms));
    const r = await submitElysium(admin, host.id, s.intent, s.sigs);
    assert.ok(r.ok, JSON.stringify(r));
    db.rows("rooms").find((x) => x.id === terms.roomUuid)!.founders = founders;
    Object.assign(db.rows("rooms").find((x) => x.id === terms.roomUuid)!, { yes_total_cents: 100, no_total_cents: 0 });
    return terms.roomUuid;
  }
  /** A stake with a gift, wired as app/rooms/actions.ts wires it. */
  async function stakeWithGift(user: User, giftId: string, roomId: string, cents: number, between?: () => Promise<void>, afterFunding?: () => Promise<void>, side: "yes" | "no" = "no") {
    const r = db.rows("rooms").find((x) => x.id === roomId)!;
    const s = await signed(user, "join", joinTerms(r as Parameters<typeof joinTerms>[0], side, cents)!, { p_room: roomId, custody: "elysium", gift_id: giftId });
    await between?.();
    const res = await submitElysium(admin, user.id, s.intent, s.sigs, undefined, async (stake) => {
      const funded = await fundGift(admin, { giftId, userId: user.id, intentId: s.intent.id, roomId, wallet: user.account.address, amountCents: cents, side, stake });
      if (funded.ok) await afterFunding?.();
      return funded;
    });
    if (res.ok || !res.pending) await settleGift(admin, giftId, s.intent.id, res.ok);
    return { res, intent: s.intent };
  }

  before(async () => {
    await test.setAutomine(true);
    for (const a of [owner.address, ...Object.values(keys).map((k) => privateKeyToAccount(k).address)]) await test.setBalance({ address: a, value: parseEther("10") });
    await test.setCode({ address: PERMIT2_ADDRESS, bytecode: readFileSync(new globalThis.URL("contracts/test/fixtures/permit2.runtime.hex", root), "utf8").trim() as Hex });
    const token = await deploy("TestUSDC", [owner.address]);
    const caps = { minStakeCents: BigInt(100), maxStakeCents: BigInt(10_000), maxPoolCents: BigInt(200_000), maxTotalHeldCents: BigInt(2_000_000) };
    const rooms = await deploy("RivalyRooms", [token, PERMIT2_ADDRESS, owner.address, privateKeyToAccount(keys.RELAYER).address, privateKeyToAccount(keys.RESOLVER).address, "0x00000000000000000000000000000000000000Ad", owner.address, caps]);
    cfg = { chain: foundry, rpcUrl: URL!, usdc: token, rooms, transfers: owner.address };
    for (const [k, v] of Object.entries(keys)) process.env[`ELYSIUM_${k}_KEY`] = v;
    setChainConfigForTests(cfg);
    setQueueStoreForTests(store);
    offset = Number((await reader.getBlock()).timestamp) * 1000 - realNow();
    Date.now = () => realNow() + offset;
    await mint(welcome, 10_000);
    db.rows("feature_flags").push({ key: "stake_gifts", enabled: true });
  });
  after(() => {
    Date.now = realNow;
    setChainConfigForTests(undefined);
    setQueueStoreForTests(null);
    for (const k of Object.keys(keys)) delete process.env[`ELYSIUM_${k}_KEY`];
  });

  it("an empty wallet stakes the gift alone; the gift wallet pays exactly $1", async () => {
    const [u, r] = [await newUser(0), await room()];
    const g = give(u);
    const had = await usdc(welcome);
    assert.equal((await activeGift(admin, u.id))?.cents, 100);
    const { res } = await stakeWithGift(u, g, r, 100);
    assert.ok(res.ok, JSON.stringify(res));
    assert.equal(await usdc(welcome), had - 100);
    assert.equal(await usdc(u.account.address), 0);
    assert.equal((await readPosition(reader, cfg, r, u.account.address)).amountCents, 100);
    assert.equal(giftRow(g).status, "used");
    assert.equal(await activeGift(admin, u.id), null);
  });

  it("tops up their own money in one stake", async () => {
    const [u, r] = [await newUser(400), await room()];
    const { res } = await stakeWithGift(u, give(u), r, 500);
    assert.ok(res.ok, JSON.stringify(res));
    assert.equal(await usdc(u.account.address), 0);
    assert.equal((await readPosition(reader, cfg, r, u.account.address)).amountCents, 500);
  });

  it("two stakes at once: only one gets the gift", async () => {
    const [u, a, b] = [await newUser(0), await room(), await room()];
    const g = give(u);
    const had = await usdc(welcome);
    const out = await Promise.all([stakeWithGift(u, g, a, 100), stakeWithGift(u, g, b, 100)]);
    assert.equal(out.filter((o) => o.res.ok).length, 1, JSON.stringify(out.map((o) => o.res)));
    assert.equal(await usdc(welcome), had - 100);
    assert.equal(giftRow(g).status, "used");
  });

  it("refused, with nothing sent: other rooms, ended, someone else's, switched off, own money gone", async () => {
    const had = await usdc(welcome);
    const [open, plain] = [await room(), await room(false)];
    const flag = db.rows("feature_flags")[0];
    const u = await newUser(0);
    const g = give(u);
    assert.equal((await stakeWithGift(u, g, plain, 100)).res.ok, false);
    const late = await newUser(0);
    const ended = give(late, { expires_at: new Date(Date.now() - 1000).toISOString() });
    assert.equal(await activeGift(admin, late.id), null);
    assert.equal((await stakeWithGift(late, ended, open, 100)).res.ok, false);
    const thief = await newUser(0);
    assert.equal((await stakeWithGift(thief, g, open, 100)).res.ok, false);
    const spender = await newUser(400);
    const sg = give(spender);
    const moved = await stakeWithGift(spender, sg, open, 500, () => send("burn", [spender.account.address, BigInt(4_000_000)]).catch(async () => {
      await test.setBalance({ address: spender.account.address, value: parseEther("1") });
      const w = createWalletClient({ account: spender.account, chain: foundry, transport });
      await reader.waitForTransactionReceipt({ hash: await w.writeContract({ address: cfg.usdc, abi: artifact("TestUSDC").abi, functionName: "transfer", args: [owner.address, BigInt(4_000_000)] }) });
    }));
    assert.equal(moved.res.ok, false);
    flag.enabled = false;
    assert.equal(await activeGift(admin, u.id), null);
    assert.equal((await stakeWithGift(u, g, open, 100)).res.ok, false);
    flag.enabled = true;
    assert.equal(await usdc(welcome), had);
    for (const id of [g, sg]) assert.equal(giftRow(id).status, "ready");
  });

  it("an empty gift wallet stops the stake and keeps the gift", async () => {
    const [u, r] = [await newUser(0), await room()];
    const g = give(u);
    const w = createWalletClient({ account: privateKeyToAccount(keys.WELCOME), chain: foundry, transport });
    const all = BigInt(await usdc(welcome)) * BigInt(10_000);
    await reader.waitForTransactionReceipt({ hash: await w.writeContract({ address: cfg.usdc, abi: artifact("TestUSDC").abi, functionName: "transfer", args: [owner.address, all] }) });
    assert.equal((await stakeWithGift(u, g, r, 100)).res.ok, false);
    assert.equal(giftRow(g).status, "ready");
    await mint(welcome, 10_000);
    assert.ok((await stakeWithGift(u, g, r, 100)).res.ok);
  });

  it("a request that died: recovery follows the stake, and never sends twice", async () => {
    const r = await room();
    const anyStake = { to: owner.address, data: "0x" as Hex };
    const old = () => new Date(Date.now() - 10 * 60_000).toISOString();
    const intent = (status: string) => {
      const id = crypto.randomUUID();
      db.rows("stake_intents").push({ id, status });
      return id;
    };
    // Claimed, never sent.
    const a = await newUser(0);
    const ga = give(a, { status: "using", attempts: 1, intent_id: intent("failed"), room_id: r, updated_at: old() });
    // Sent, and the stake failed: the $1 is in their wallet.
    const b = await newUser(0);
    const gb = give(b);
    const ib = intent("failed");
    assert.deepEqual(await fundGift(admin, { giftId: gb, userId: b.id, intentId: ib, roomId: r, wallet: b.account.address, amountCents: 100, side: "no", stake: anyStake }), { ok: true });
    giftRow(gb).updated_at = old();
    // Sent, and the stake landed.
    const c = await newUser(0);
    const gc = give(c);
    const ic = intent("completed");
    assert.ok((await fundGift(admin, { giftId: gc, userId: c.id, intentId: ic, roomId: r, wallet: c.account.address, amountCents: 100, side: "no", stake: anyStake })).ok);
    giftRow(gc).updated_at = old();
    // Still being worked on: left alone.
    const d = await newUser(0);
    const gd = give(d, { status: "using", attempts: 1, intent_id: intent("submitted"), room_id: r, updated_at: old() });

    const had = await usdc(welcome);
    assert.equal(await recoverGifts(admin), 3);
    assert.deepEqual([ga, gb, gc, gd].map((g) => giftRow(g).status), ["ready", "returned", "used", "using"]);
    assert.equal(await usdc(welcome), had);
    assert.equal(await usdc(b.account.address), 100);
  });

  // ── Attacks ───────────────────────────────────────────────────────────────

  /** Every dollar that left the gift wallet, by gift. No gift may appear twice. */
  function sentPerGift(): Map<string, number> {
    const n = new Map<string, number>();
    for (const t of store.rows.values()) if (t.kind === "stake_gift" && t.status === "confirmed") n.set(String(t.ref.gift), (n.get(String(t.ref.gift)) ?? 0) + 1);
    return n;
  }
  const paidOnce = () => assert.ok([...sentPerGift().values()].every((n) => n === 1), "a gift was sent twice");
  const move = async (from: PrivateKeyAccount, cents: number) => {
    await test.setBalance({ address: from.address, value: parseEther("1") });
    const w = createWalletClient({ account: from, chain: foundry, transport });
    await reader.waitForTransactionReceipt({ hash: await w.writeContract({ address: cfg.usdc, abi: artifact("TestUSDC").abi, functionName: "transfer", args: [owner.address, BigInt(cents) * BigInt(10_000)] }) });
  };

  it("spam: 25 stakes at once from one person pay one gift, and it ends as used", async () => {
    const u = await newUser(0);
    const g = give(u);
    const rooms: string[] = [];
    for (let i = 0; i < 5; i++) rooms.push(await room());
    const had = await usdc(welcome);
    const out = await Promise.all(Array.from({ length: 25 }, (_, i) => stakeWithGift(u, g, rooms[i % 5], 100)));
    assert.equal(out.filter((o) => o.res.ok).length, 1);
    assert.equal(await usdc(welcome), had - 100);
    assert.equal(await usdc(u.account.address), 0);
    assert.equal(giftRow(g).status, "used");
    paidOnce();
  });

  it("the losing stake of two can't change the winner's gift", async () => {
    const [u, a, b] = [await newUser(0), await room(), await room()];
    const g = give(u);
    let loser = false;
    const win = await stakeWithGift(u, g, a, 100, undefined, async () => {
      loser = (await stakeWithGift(u, g, b, 100)).res.ok;
      assert.equal(giftRow(g).status, "funded");
    });
    assert.equal(loser, false);
    assert.ok(win.res.ok);
    assert.equal(giftRow(g).status, "used");
  });

  it("a stake that can't land is refused before the gift is sent", async () => {
    const [u, r] = [await newUser(200), await room()];
    const terms = joinTerms(db.rows("rooms").find((x) => x.id === r) as Parameters<typeof joinTerms>[0], "no", 100)!;
    const own = await signed(u, "join", terms, { p_room: r, custody: "elysium" });
    const g = give(u);
    const had = await usdc(welcome);
    // Already in the room on chain by the time the gift stake is sent.
    const again = await stakeWithGift(u, g, r, 100, async () => {
      assert.ok((await submitElysium(admin, u.id, own.intent, own.sigs)).ok);
    });
    assert.equal(again.res.ok, false);
    // Stakes paused on the contract.
    const guardian = "0x00000000000000000000000000000000000000Ad" as Address;
    const contractCall = async (account: PrivateKeyAccount | Address, fn: string) => {
      const w = createWalletClient({ account, chain: foundry, transport });
      await reader.waitForTransactionReceipt({ hash: await w.writeContract({ address: cfg.rooms, abi: artifact("RivalyRooms").abi, functionName: fn, args: [] }) });
    };
    await test.setBalance({ address: guardian, value: parseEther("1") });
    await test.impersonateAccount({ address: guardian });
    const other = await room();
    await contractCall(guardian, "pauseStakes");
    assert.equal((await stakeWithGift(u, g, other, 100)).res.ok, false);
    await contractCall(owner, "unpauseStakes");
    assert.equal(await usdc(welcome), had);
    assert.equal(giftRow(g).status, "ready");
    assert.ok((await stakeWithGift(u, g, other, 100)).res.ok);
  });

  it("someone else's signature gets nothing", async () => {
    const [u, x, r] = [await newUser(0), await newUser(0), await room()];
    const g = give(u);
    const had = await usdc(welcome);
    const s = await signed(u, "join", joinTerms(db.rows("rooms").find((q) => q.id === r) as Parameters<typeof joinTerms>[0], "no", 100)!, { p_room: r, custody: "elysium", gift_id: g });
    const forged = await x.account.signMessage({ message: "mine" });
    let asked = false;
    const res = await submitElysium(admin, u.id, s.intent, { ...s.sigs, stake: forged }, undefined, async () => ((asked = true), { ok: true }));
    assert.equal(res.ok, false);
    assert.equal(asked, false);
    assert.equal(await usdc(welcome), had);
  });

  it("taking the $1 out mid-stake: the most it can ever cost is that one gift", async () => {
    const [u, a, b] = [await newUser(0), await room(), await room()];
    const g = give(u);
    const had = await usdc(welcome);
    assert.equal((await stakeWithGift(u, g, a, 100, undefined, () => move(u.account, 100))).res.ok, false);
    assert.equal(giftRow(g).status, "returned");
    assert.equal((await stakeWithGift(u, g, b, 100)).res.ok, false);
    assert.equal(giftRow(g).status, "returned");
    assert.equal(await usdc(welcome), had - 100);
    paidOnce();
  });

  it("nobody on the other side: refused, so a gift can't come back as cash from an empty room", async () => {
    const [u, r] = [await newUser(0), await room()];
    const g = give(u);
    const had = await usdc(welcome);
    assert.equal((await stakeWithGift(u, g, r, 100, undefined, undefined, "yes")).res.ok, false);
    assert.equal(await usdc(welcome), had);
    assert.equal(giftRow(g).status, "ready");
    db.rows("rooms").find((x) => x.id === r)!.no_total_cents = 100;
    assert.ok((await stakeWithGift(u, g, r, 100, undefined, undefined, "yes")).res.ok);
  });

  it("while it's being placed, withdrawals are held; before and after, they aren't", async () => {
    const [u, r] = [await newUser(400), await room()];
    const g = give(u);
    const out = "0x000000000000000000000000000000000000bEEF" as Address;
    // Past the balance and signature checks, straight to the hold: the PIN is never reached.
    const held = async () => {
      const draft = await draftSend(reader, cfg, u.account.address, out, 100);
      const m = sendMessages(draft);
      const sigs = { send: await u.account.signTypedData(m.send as never), usdcPermit: m.usdcPermit ? await u.account.signTypedData(m.usdcPermit as never) : null };
      const res = await submitSend(admin, u.id, u.account.address, sendDraftToJson(draft), sigs);
      return !res.ok && res.error === GIFT_HOLD;
    };
    assert.equal(await giftHold(admin, u.id, 100, async () => 400), null);
    let during = false;
    assert.ok((await stakeWithGift(u, g, r, 500, undefined, async () => void (during = await held()))).res.ok);
    assert.equal(during, true);
    assert.equal(await giftHold(admin, u.id, 100, async () => 400), null);
    // A record stuck by a fault never holds a wallet for long.
    Object.assign(giftRow(g), { status: "funded", updated_at: new Date(Date.now() - 11 * 60_000).toISOString() });
    assert.equal(await giftHold(admin, u.id, 100, async () => 400), null);
  });

  it("a stake that fails after the $1 arrives: it stays a free stake, and the same $1 is used next time", async () => {
    const [u, a, b] = [await newUser(300), await room(), await room()];
    const g = give(u);
    const had = await usdc(welcome);
    const guardian = "0x00000000000000000000000000000000000000Ad" as Address;
    const contractCall = async (account: PrivateKeyAccount | Address, fn: string) => {
      const w = createWalletClient({ account, chain: foundry, transport });
      await reader.waitForTransactionReceipt({ hash: await w.writeContract({ address: cfg.rooms, abi: artifact("RivalyRooms").abi, functionName: fn, args: [] }) });
    };
    await test.impersonateAccount({ address: guardian });
    // Everything stops in the second between the two.
    assert.equal((await stakeWithGift(u, g, a, 100, undefined, () => contractCall(guardian, "pauseStakes"))).res.ok, false);
    await contractCall(owner, "unpauseStakes");
    assert.equal(await usdc(welcome), had - 100);
    assert.equal(await usdc(u.account.address), 400);
    assert.equal(giftRow(g).status, "returned");
    assert.equal((await activeGift(admin, u.id))?.inWallet, true);

    // Their own $3 can leave. The free $1 can't.
    const out = "0x000000000000000000000000000000000000bEEF" as Address;
    const withdraw = async (cents: number) => {
      const draft = await draftSend(reader, cfg, u.account.address, out, cents);
      const m = sendMessages(draft);
      const sigs = { send: await u.account.signTypedData(m.send as never), usdcPermit: m.usdcPermit ? await u.account.signTypedData(m.usdcPermit as never) : null };
      return submitSend(admin, u.id, u.account.address, sendDraftToJson(draft), sigs);
    };
    const all = await withdraw(400);
    assert.ok(!all.ok && /free stake/.test(all.error), JSON.stringify(all));
    assert.ok(await giftHold(admin, u.id, 301, async () => 400));
    assert.equal(await giftHold(admin, u.id, 300, async () => 400), null);

    // Tapped again, many times at once: in one room, once, with nothing more from the gift wallet.
    const again = await Promise.all([a, b, a, b, a].map((r) => stakeWithGift(u, g, r, 100)));
    assert.equal(again.filter((x) => x.res.ok).length, 1, JSON.stringify(again.map((x) => x.res)));
    assert.equal(await usdc(welcome), had - 100);
    assert.equal(await usdc(u.account.address), 300);
    assert.equal(giftRow(g).status, "used");
    assert.equal(await giftHold(admin, u.id, 300, async () => 300), null);
    paidOnce();
  });

  it("their own money is never stuck: ended, switched off, or the lookup failing", async () => {
    const u = await newUser(0);
    const g = give(u, { status: "returned" });
    const ask = () => giftHold(admin, u.id, 100, async () => 100);
    assert.ok(await ask());
    db.rows("feature_flags")[0].enabled = false;
    assert.equal(await ask(), null);
    db.rows("feature_flags")[0].enabled = true;
    giftRow(g).expires_at = new Date(Date.now() - 1000).toISOString();
    assert.equal(await ask(), null);
    assert.equal(await activeGift(admin, u.id), null);
    const broken = { from: () => { throw new Error("down"); } } as unknown as Admin;
    assert.equal(await giftHold(broken, u.id, 100, async () => 100), null);
  });

  it("a withdrawal already on its way: the gift waits for it", async () => {
    const [u, r] = [await newUser(400), await room()];
    const g = give(u);
    const had = await usdc(welcome);
    const open = store.open.bind(store);
    store.open = async (c, from) => [...(await open(c, from)), { user_id: u.id, kind: "withdraw", status: "sent" } as never];
    const res = await fundGift(admin, { giftId: g, userId: u.id, intentId: crypto.randomUUID(), roomId: r, wallet: u.account.address, amountCents: 500, side: "no", stake: { to: owner.address, data: "0x" } });
    store.open = open;
    assert.equal(res.ok, false);
    assert.equal(giftRow(g).status, "ready");
    assert.equal(await usdc(welcome), had);
  });

  it("a very late request can't reopen a gift a newer stake has claimed", async () => {
    const [u, r] = [await newUser(0), await room()];
    const g = give(u);
    // The first try's transfer is refused only after a second try has claimed the gift.
    const insert = store.insertIfAbsent.bind(store);
    store.insertIfAbsent = async (row) => {
      if (row.idempotency_key !== `stake_gift:${g}:1`) return insert(row);
      Object.assign(giftRow(g), { status: "using", attempts: 2, intent_id: "newer" });
      return insert({ ...row, status: "cancelled" });
    };
    const res = await stakeWithGift(u, g, r, 100);
    store.insertIfAbsent = insert;
    assert.equal(res.res.ok, false);
    assert.deepEqual([giftRow(g).status, giftRow(g).attempts, giftRow(g).intent_id], ["using", 2, "newer"]);
  });

  it("flood: 40 people at once, with money for only 25 gifts, one block a second", async () => {
    const r = await room();
    const people: { u: User; g: string }[] = [];
    for (let i = 0; i < 40; i++) {
      const u = await newUser(0);
      people.push({ u, g: give(u) });
    }
    await move(privateKeyToAccount(keys.WELCOME), (await usdc(welcome)) - 2_500);
    await test.setAutomine(false);
    await test.setIntervalMining({ interval: 1 });
    const t0 = realNow();
    // Three taps each.
    const out = await Promise.all(people.flatMap((p) => [0, 1, 2].map(() => stakeWithGift(p.u, p.g, r, 100))));
    const took = realNow() - t0;
    // Whatever was still confirming is finished by the every-minute recovery.
    offset += 6 * 60_000;
    for (let i = 0; i < 6 && db.rows("stake_gifts").some((g) => g.status === "using" || g.status === "funded"); i++) {
      await recoverElysiumStakes(admin);
      await recoverGifts(admin);
      await new Promise((ok) => setTimeout(ok, 1_100));
      offset += 5 * 60_000;
    }
    await test.setIntervalMining({ interval: 0 });
    await test.setAutomine(true);
    const mine = people.map((p) => giftRow(p.g).status);
    const count = (s: string) => mine.filter((x) => x === s).length;
    console.log(`flood: ${took} ms, straight in ${out.filter((o) => o.res.ok).length}, used ${count("used")}, cash ${count("returned")}, still theirs ${count("ready")}, open ${count("using") + count("funded")}`);
    paidOnce();
    assert.equal(await usdc(welcome), 2_500 - 100 * (count("used") + count("returned")));
    assert.ok((await usdc(welcome)) >= 0);
    assert.equal(count("using") + count("funded"), 0);
    let inRoom = 0;
    for (const p of people) {
      const pos = (await readPosition(reader, cfg, r, p.u.account.address)).amountCents;
      inRoom += pos;
      // Each person holds at most one gift, in the room or in their wallet.
      assert.ok(pos + (await usdc(p.u.account.address)) <= 100);
      if (giftRow(p.g).status === "used") assert.equal(pos, 100);
      if (giftRow(p.g).status === "ready") assert.equal(pos + (await usdc(p.u.account.address)), 0);
    }
    assert.equal(inRoom, 100 * count("used"));
    await mint(welcome, 10_000);
  });

  it("crashes at random points: money and records always agree", async () => {
    const r = await room();
    const had = await usdc(welcome);
    const people: { u: User; g: string; at: number }[] = [];
    for (let i = 0; i < 12; i++) {
      const u = await newUser(0);
      people.push({ u, g: give(u), at: i % 4 });
    }
    // 0: no crash. 1: dies before the transfer. 2: dies right after it. 3: dies after the stake.
    const insert = store.insertIfAbsent.bind(store);
    const doomed = new Set(people.filter((p) => p.at === 1).map((p) => `stake_gift:${p.g}:1`));
    store.insertIfAbsent = async (row) => {
      if (doomed.has(row.idempotency_key)) throw new Error("crashed");
      return insert(row);
    };
    for (const p of people) {
      await stakeWithGift(p.u, p.g, r, 100, undefined, p.at === 2 ? () => Promise.reject(new Error("crashed")) : undefined).catch(() => null);
      if (p.at === 3) giftRow(p.g).status = "funded"; // its last write never happened
    }
    store.insertIfAbsent = insert;
    offset += 6 * 60_000;
    await recoverElysiumStakes(admin);
    await recoverGifts(admin);
    await recoverGifts(admin);
    assert.deepEqual(people.map((p) => giftRow(p.g).status), people.map((p) => ["used", "ready", "returned", "used"][p.at]));
    assert.equal(await usdc(welcome), had - 900);
    paidOnce();
  });
});
