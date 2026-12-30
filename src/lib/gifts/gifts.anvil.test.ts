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
import { createPayload, joinTerms, newRoomTerms, prepareElysium, setQueueStoreForTests, submitElysium } from "../chain/stake-flow.ts";
import { readPosition, usdcCents, type RoomTerms } from "../chain/stakes.ts";
import { signStakeDraft } from "../chain/sign-stake.ts";
import { MemoryAdmin } from "../chain/testing/memory-admin.ts";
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
    return terms.roomUuid;
  }
  /** A stake with a gift, wired as app/rooms/actions.ts wires it. */
  async function stakeWithGift(user: User, giftId: string, roomId: string, cents: number, between?: () => Promise<void>) {
    const r = db.rows("rooms").find((x) => x.id === roomId)!;
    const s = await signed(user, "join", joinTerms(r as Parameters<typeof joinTerms>[0], "no", cents)!, { p_room: roomId, custody: "elysium", gift_id: giftId });
    await between?.();
    const res = await submitElysium(admin, user.id, s.intent, s.sigs, undefined, () =>
      fundGift(admin, { giftId, userId: user.id, intentId: s.intent.id, roomId, wallet: user.account.address, amountCents: cents }),
    );
    if (res.ok || !res.pending) await settleGift(admin, giftId, res.ok);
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
    assert.deepEqual(await fundGift(admin, { giftId: gb, userId: b.id, intentId: ib, roomId: r, wallet: b.account.address, amountCents: 100 }), { ok: true });
    giftRow(gb).updated_at = old();
    // Sent, and the stake landed.
    const c = await newUser(0);
    const gc = give(c);
    const ic = intent("completed");
    assert.ok((await fundGift(admin, { giftId: gc, userId: c.id, intentId: ic, roomId: r, wallet: c.account.address, amountCents: 100 })).ok);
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
});
