// The Elysium money paths end to end, as the app runs them: stake-flow.ts
// (prepare → sign → submit → room/entry written, refunds, recovery),
// settlement/settle-elysium.ts (results, the window, payouts, the fee ledger)
// and fees.ts (host claims, Rivaly's collection) — against the real contracts
// on a local chain (anvil) and an in-memory stand-in for the database
// (testing/memory-admin.ts). Skipped unless ANVIL_URL is set.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
  parseEther,
  type Address,
  type Hex,
  type PrivateKeyAccount,
  type PublicClient,
} from "viem";
import { foundry } from "viem/chains";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { PERMIT2_ADDRESS, setChainConfigForTests, type ChainConfig } from "./config.ts";
import { MemoryQueueStore } from "./queue-store.ts";
import { settleJob, type QueueDeps, type Signer, type TxRow } from "./queue.ts";
import { draftFromJson, encodeStakeCall, readPosition, stakeMessages, usdcCents, type RoomTerms } from "./stakes.ts";
import {
  createPayload,
  joinTerms,
  newRoomTerms,
  prepareElysium,
  recoverElysiumStakes,
  returnUnrecordedRooms,
  setQueueStoreForTests,
  submitElysium,
} from "./stake-flow.ts";
import { claimElysiumHostFees, collectElysiumTreasury, contractBooks, hostBalanceCents, recoverElysiumClaims } from "./fees.ts";
import { payElysiumRoom } from "../settlement/settle-elysium.ts";
import { MemoryAdmin } from "./testing/memory-admin.ts";
import { signStakeDraft } from "./sign-stake.ts";
import { stakeToCents } from "../stake-amount.ts";

// The emergency-stop key: only has to differ from the others here.
const GUARDIAN = "0x00000000000000000000000000000000000000Ad";
const URL = process.env.ANVIL_URL;
const root = new globalThis.URL("../../../", import.meta.url);
const artifact = (name: string) =>
  JSON.parse(readFileSync(new globalThis.URL(`contracts/out/${name}.sol/${name}.json`, root), "utf8")) as { abi: unknown[]; bytecode: { object: Hex } };

type Admin = Parameters<typeof submitElysium>[0];
type Row = Record<string, unknown>;

describe("Elysium flows with the database (in memory) and a local chain", { skip: !URL && "ANVIL_URL not set" }, () => {
  const transport = http(URL);
  const reader = createPublicClient({ chain: foundry, transport }) as PublicClient;
  const test = createTestClient({ chain: foundry, mode: "anvil", transport });
  const owner = privateKeyToAccount(generatePrivateKey()); // also the treasury
  const relayerKey = generatePrivateKey();
  const resolverKey = generatePrivateKey();
  const store = new MemoryQueueStore();
  const db = new MemoryAdmin();
  const admin = db as unknown as Admin;
  let cfg: ChainConfig;

  // The app reads the wall clock; anvil's clock runs ahead after other tests
  // warp it. The app's clock follows the chain's here.
  const realNow = Date.now.bind(Date);
  let offsetMs = 0;
  const chainNow = async () => Number((await reader.getBlock({ blockTag: "latest" })).timestamp);
  const syncClock = async () => {
    offsetMs = (await chainNow()) * 1000 - realNow();
  };
  const warp = async (seconds: number) => {
    await test.increaseTime({ seconds });
    await test.mine({ blocks: 1 });
    await syncClock();
  };

  async function deploy(name: string, args: unknown[]): Promise<Address> {
    const a = artifact(name);
    const wallet = createWalletClient({ account: owner, chain: foundry, transport });
    const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args });
    return (await reader.waitForTransactionReceipt({ hash })).contractAddress!;
  }

  interface User {
    id: string;
    account: PrivateKeyAccount;
  }

  async function newUser(dollars = 1_000): Promise<User> {
    const account = privateKeyToAccount(generatePrivateKey());
    const wallet = createWalletClient({ account: owner, chain: foundry, transport });
    const hash = await wallet.writeContract({ address: cfg.usdc, abi: artifact("TestUSDC").abi, functionName: "mint", args: [account.address, BigInt(dollars) * BigInt(1_000_000)] });
    await reader.waitForTransactionReceipt({ hash });
    const id = crypto.randomUUID();
    db.rows("profiles").push({ id, evm_wallet_address: account.address });
    return { id, account };
  }

  /** What actions.ts's prepareStake stores: an intent holding the draft the user signs. */
  async function prepare(user: User, kind: "create" | "join", terms: RoomTerms, payload: Row) {
    const prep = await prepareElysium(user.account.address, terms);
    const intent = {
      id: crypto.randomUUID(),
      user_id: user.id,
      kind,
      room_id: kind === "join" ? terms.roomUuid : null,
      payload,
      side: terms.side,
      amount_cents: terms.amountCents,
      wallet_address: user.account.address,
      message_base64: prep.messageBase64,
      last_valid_block_height: prep.deadline,
      status: "submitted", // claimed, as submitElysiumStake does before calling submitElysium
      error: null,
      tx_signature: null,
      created_at: new Date(Date.now()).toISOString(),
    };
    db.rows("stake_intents").push(intent);
    const draft = draftFromJson(prep.draftJson);
    // Signed exactly as the browser does it (sign-stake.ts), with the user's own key.
    const sigs = await signStakeDraft(
      JSON.parse(JSON.stringify(prep.draftJson)),
      { side: terms.side, amountCents: terms.amountCents, signer: user.account.address },
      (data) => user.account.signTypedData(data),
    );
    return { intent, sigs, draft };
  }

  async function createRoom(host: User, side: "yes" | "no", cents: number, kickoffInSeconds = 3_600) {
    const kickoff = new Date(((await chainNow()) + kickoffInSeconds) * 1000).toISOString();
    const terms = newRoomTerms(host.account.address, kickoff, 300, 200, side, cents);
    const p = await prepare(host, "create", terms, createPayload(terms));
    return { ...p, terms, res: await submitElysium(admin, host.id, p.intent, p.sigs) };
  }

  async function join(user: User, roomId: string, side: "yes" | "no", cents: number) {
    const room = db.rows("rooms").find((r) => r.id === roomId)!;
    const terms = joinTerms(room as Parameters<typeof joinTerms>[0], side, cents)!;
    const p = await prepare(user, "join", terms, { p_room: roomId, custody: "elysium" });
    return { ...p, res: await submitElysium(admin, user.id, p.intent, p.sigs) };
  }

  const intentRow = (id: string) => db.rows("stake_intents").find((i) => i.id === id)!;
  const entriesOf = (roomId: string) => db.rows("entries").filter((e) => e.room_id === roomId);
  const usdc = (a: Address) => usdcCents(reader, cfg, a);

  before(async () => {
    await test.setAutomine(true);
    const relayer = privateKeyToAccount(relayerKey);
    const resolver = privateKeyToAccount(resolverKey);
    for (const a of [owner, relayer, resolver]) await test.setBalance({ address: a.address, value: parseEther("10") });
    await test.setCode({ address: PERMIT2_ADDRESS, bytecode: readFileSync(new globalThis.URL("contracts/test/fixtures/permit2.runtime.hex", root), "utf8").trim() as Hex });
    const token = await deploy("TestUSDC", [owner.address]);
    const caps = { minStakeCents: BigInt(100), maxStakeCents: BigInt(100_000_000), maxPoolCents: BigInt(10_000_000_000), maxTotalHeldCents: (BigInt(1) << BigInt(64)) - BigInt(1) };
    const rooms = await deploy("RivalyRooms", [token, PERMIT2_ADDRESS, owner.address, relayer.address, resolver.address, GUARDIAN, owner.address, caps]);
    cfg = { chain: foundry, rpcUrl: URL!, usdc: token, rooms, transfers: owner.address };

    // The app's own wiring, pointed at the local chain and the in-memory queue.
    process.env.ELYSIUM_RELAYER_KEY = relayerKey;
    process.env.ELYSIUM_RESOLVER_KEY = resolverKey;
    setChainConfigForTests(cfg);
    setQueueStoreForTests(store);
    Date.now = () => realNow() + offsetMs;
    await syncClock();
  });

  after(() => {
    Date.now = realNow;
    setChainConfigForTests(undefined);
    setQueueStoreForTests(null);
    delete process.env.ELYSIUM_RELAYER_KEY;
    delete process.env.ELYSIUM_RESOLVER_KEY;
  });

  it("create and join: the stake lands on chain first, then the room and entries are written", async () => {
    const host = await newUser();
    const rival = await newUser();
    const before = await usdc(host.account.address);

    const c = await createRoom(host, "yes", 2_500);
    assert.ok(c.res.ok, JSON.stringify(c.res));
    if (!c.res.ok) return;
    const roomId = c.res.roomId;
    assert.equal(roomId, c.terms.roomUuid);
    assert.equal(intentRow(c.intent.id).status, "completed");
    assert.equal(intentRow(c.intent.id).tx_signature, c.res.txHash);
    assert.equal(await usdc(host.account.address), before - 2_500);
    assert.equal(await hostEarningsAddress(roomId), host.account.address.toLowerCase());

    const j = await join(rival, roomId, "no", 1_500);
    assert.ok(j.res.ok, JSON.stringify(j.res));
    const entries = entriesOf(roomId);
    assert.equal(entries.length, 2);
    for (const [u, side, cents] of [[host, "yes", 2_500], [rival, "no", 1_500]] as const) {
      const pos = await readPosition(reader, cfg, roomId, u.account.address);
      assert.deepEqual([pos.status, pos.side, pos.amountCents], ["active", side, cents]);
      assert.ok(entries.some((e) => e.user_id === u.id && e.side === side && e.amount_cents === cents));
    }
  });

  async function hostEarningsAddress(roomId: string) {
    return String(db.rows("rooms").find((r) => r.id === roomId)?.chain_host).toLowerCase();
  }

  it("a wallet built to burn gas can't make the relayer pay for it, to open a room or to join one", async () => {
    const [host, burner] = [await newUser(), await newUser()];
    const c = await createRoom(host, "yes", 1_000);
    assert.ok(c.res.ok);
    if (!c.res.ok) return;
    const relayer = privateKeyToAccount(relayerKey).address;
    const newRoom = newRoomTerms(burner.account.address, new Date(((await chainNow()) + 3_600) * 1000).toISOString(), 300, 200, "yes", 1_000);
    const opening = await prepare(burner, "create", newRoom, createPayload(newRoom));
    const joining = await prepare(burner, "join", joinTerms(db.rows("rooms").find((r) => r.id === c.terms.roomUuid) as Parameters<typeof joinTerms>[0], "no", 1_000)!, { p_room: c.terms.roomUuid, custody: "elysium" });
    // Answers "valid" to any signature after about 5 million gas of work.
    await test.setCode({ address: burner.account.address, bytecode: "0x620300005b6001900380600457631626ba7e60e01b60005260206000f3" });
    const before = await reader.getBalance({ address: relayer });
    for (const p of [opening, joining]) assert.equal((await submitElysium(admin, burner.id, p.intent, p.sigs)).ok, false);
    assert.equal(await reader.getBalance({ address: relayer }), before);
    assert.equal(await usdc(burner.account.address), 100_000);
  });

  it("a double tap (the same intent submitted twice) stakes once and writes one entry", async () => {
    const host = await newUser();
    const c = await createRoom(host, "no", 1_000);
    assert.ok(c.res.ok);
    const after1 = await usdc(host.account.address);
    const again = await submitElysium(admin, host.id, c.intent, c.sigs);
    assert.ok(again.ok, JSON.stringify(again));
    assert.equal(again.ok && again.roomId, c.terms.roomUuid);
    assert.equal(await usdc(host.account.address), after1, "no second stake");
    assert.equal(entriesOf(c.terms.roomUuid).length, 1);
  });

  it("the database refuses the entry before kick-off: the stake is refunded to the wallet", async () => {
    const host = await newUser();
    const c = await createRoom(host, "yes", 1_000);
    assert.ok(c.res.ok);
    const rival = await newUser();
    const before = await usdc(rival.account.address);
    db.failNext("join_room_with_stake", "room_closed");
    const j = await join(rival, c.terms.roomUuid, "no", 1_200);
    assert.equal(j.res.ok, false);
    assert.match(!j.res.ok ? j.res.error : "", /isn't open for entries anymore.*on its way back/);
    assert.match(String(intentRow(j.intent.id).error), /^refunded:0x/);
    assert.equal(await usdc(rival.account.address), before, "money back");
    assert.equal((await readPosition(reader, cfg, c.terms.roomUuid, rival.account.address)).status, "refunded");
    assert.equal(entriesOf(c.terms.roomUuid).length, 1);
  });

  it("the database refuses a new room in the last seconds before kick-off: its stake is returned later", async () => {
    const host = await newUser();
    db.failNext("create_room_with_stake", "match_not_found");
    const c = await createRoom(host, "yes", 1_000, 20); // kick-off in 20s: inside the 30s refund cut-off
    assert.equal(c.res.ok, false);
    assert.match(!c.res.ok ? c.res.error : "", /returned to your wallet automatically/);
    assert.equal(intentRow(c.intent.id).error, "paid_by_settlement");
    assert.equal((await readPosition(reader, cfg, c.terms.roomUuid, host.account.address)).status, "active");
  });

  it("a new room's stake the database never recorded is returned by the settlement job", async () => {
    const host = await newUser();
    const before = await usdc(host.account.address);
    const kickoff = new Date(((await chainNow()) + 3_600) * 1000).toISOString();

    // The stake landed, then the request died before the room was written...
    const t = newRoomTerms(host.account.address, kickoff, 300, 200, "yes", 1_000);
    const p = await prepare(host, "create", t, createPayload(t));
    const row = await settleJob(deps(), { key: `stake:${p.intent.id}`, role: "relayer", kind: "stake", to: cfg.rooms, data: encodeStakeCall(p.draft, p.sigs) });
    assert.equal(row.status, "confirmed");
    assert.equal(await usdc(host.account.address), before - 1_000);

    // ...and recovery only found it after kick-off: the database won't take the room, and it's too late to refund.
    await warp(3_700);
    intentRow(p.intent.id).created_at = new Date(Date.now() - 10 * 60_000).toISOString();
    await recoverElysiumStakes(admin);
    assert.deepEqual([intentRow(p.intent.id).status, intentRow(p.intent.id).error], ["failed", "paid_by_settlement"]);
    assert.equal(db.rows("rooms").some((r) => r.id === t.roomUuid), false);

    // A queued refund that was refused by the chain falls to the same sweep.
    const t2 = newRoomTerms(host.account.address, new Date(((await chainNow()) + 3_600) * 1000).toISOString(), 300, 200, "no", 1_000);
    const q = await prepare(host, "create", t2, createPayload(t2));
    const refund = await store.insertIfAbsent(fakeRow(`stake_refund:${q.intent.id}`));
    await store.update(refund.id, refund.updated_at, { status: "reverted", nonce: 7, tx_hash: `0x${"cd".repeat(32)}` });
    Object.assign(intentRow(q.intent.id), { status: "failed", error: `refund_queued:stake_refund:${q.intent.id}` });

    // The sweep voids the room on chain; after the 30-minute window the stake comes back.
    await returnUnrecordedRooms(admin, await chainNow());
    assert.equal(intentRow(q.intent.id).error, "never_landed");
    assert.equal(intentRow(p.intent.id).error, "paid_by_settlement", "void posted, window open");
    await warp(31 * 60);
    await returnUnrecordedRooms(admin, await chainNow());
    assert.match(String(intentRow(p.intent.id).error), /^returned:0x[0-9a-f]{64}$/);
    assert.equal(await usdc(host.account.address), before, "every cent back");
    assert.equal(await returnUnrecordedRooms(admin, await chainNow()), 0, "nothing left to do");
    assert.ok((await contractBooks()).solvent);
  });

  it("the browser refuses to sign a prepared stake that isn't what the user picked", async () => {
    const host = await newUser();
    const kickoff = new Date(((await chainNow()) + 3_600) * 1000).toISOString();
    const terms = newRoomTerms(host.account.address, kickoff, 300, 200, "yes", 1_000);
    const prep = await prepareElysium(host.account.address, terms);
    let asked = 0;
    const sign = async (data: Parameters<typeof host.account.signTypedData>[0]) => {
      asked++;
      return host.account.signTypedData(data);
    };
    const other = privateKeyToAccount(generatePrivateKey()).address;
    for (const wrong of [
      { side: "no" as const, amountCents: 1_000, signer: host.account.address },
      { side: "yes" as const, amountCents: 2_000, signer: host.account.address },
      { side: "yes" as const, amountCents: 1_000, signer: other },
    ]) {
      await assert.rejects(signStakeDraft(prep.draftJson, wrong, sign), /doesn't match/);
    }
    assert.equal(asked, 0, "the wallet was never asked to sign");
    const ok = await signStakeDraft(prep.draftJson, { side: "yes", amountCents: 1_000, signer: host.account.address.toLowerCase() }, sign);
    assert.equal(asked, 2, "first stake: the stake and the one-time USDC permission");
    assert.match(ok.stake, /^0x[0-9a-f]{130}$/);
  });

  it("a tampered draft or a wrong signature is refused before anything is sent", async () => {
    const host = await newUser();
    const kickoff = new Date(((await chainNow()) + 3_600) * 1000).toISOString();
    const terms = newRoomTerms(host.account.address, kickoff, 300, 200, "yes", 1_000);
    const p = await prepare(host, "create", terms, createPayload(terms));
    const stranger = privateKeyToAccount(generatePrivateKey());
    const m = stakeMessages(p.draft);
    const bad = await submitElysium(admin, host.id, p.intent, { stake: await stranger.signTypedData(m.stake), usdcPermit: p.sigs.usdcPermit });
    assert.equal(bad.ok, false);
    assert.match(!bad.ok ? bad.error : "", /signature didn't match/);
    assert.equal(await store.byKey(`stake:${p.intent.id}`), null, "never queued");

    const q = await prepare(host, "create", { ...terms, roomUuid: crypto.randomUUID() }, createPayload(terms)); // payload names another room
    const mismatch = await submitElysium(admin, host.id, { ...q.intent, amount_cents: 5_000 }, q.sigs);
    assert.equal(mismatch.ok, false);
    assert.equal(await store.byKey(`stake:${q.intent.id}`), null, "never queued");
  });

  it("recovery finishes stakes a request left behind: never sent, landed but not written, refused by the chain", async () => {
    const host = await newUser();
    const kickoff = new Date(((await chainNow()) + 3_600) * 1000).toISOString();
    const old = new Date(Date.now() - 10 * 60_000).toISOString();

    // 1. Claimed, then the request died before queueing anything.
    const t1 = newRoomTerms(host.account.address, kickoff, 300, 200, "yes", 1_000);
    const never = await prepare(host, "create", t1, createPayload(t1));
    intentRow(never.intent.id).created_at = old;

    // 2. Sent and confirmed, then the request died before writing the room.
    const t2 = newRoomTerms(host.account.address, kickoff, 300, 200, "no", 1_300);
    const landed = await prepare(host, "create", t2, createPayload(t2));
    const row = await settleJob(deps(), { key: `stake:${landed.intent.id}`, role: "relayer", kind: "stake", to: cfg.rooms, data: encodeStakeCall(landed.draft, landed.sigs) });
    assert.equal(row.status, "confirmed");
    intentRow(landed.intent.id).created_at = old;

    // 3. Its transaction was refused by the chain (reverted): nothing moved.
    const other = await newUser();
    const t3 = newRoomTerms(other.account.address, kickoff, 300, 200, "yes", 1_000);
    const refused = await prepare(other, "create", t3, createPayload(t3));
    const queued = await store.insertIfAbsent(fakeRow(`stake:${refused.intent.id}`));
    await store.update(queued.id, queued.updated_at, { status: "reverted", nonce: 999_999, tx_hash: `0x${"ab".repeat(32)}` });
    intentRow(refused.intent.id).created_at = old;

    // A fresh one (under 3 minutes old) is left alone: its request may still be running.
    const t4 = newRoomTerms(host.account.address, kickoff, 300, 200, "yes", 1_000);
    const fresh = await prepare(host, "create", t4, createPayload(t4));

    await recoverElysiumStakes(admin);
    assert.deepEqual([intentRow(never.intent.id).status, intentRow(never.intent.id).error], ["failed", "never sent"]);
    assert.equal(intentRow(landed.intent.id).status, "completed");
    assert.equal(entriesOf(t2.roomUuid).length, 1, "room and entry written by recovery");
    assert.equal(db.rows("rooms").find((r) => r.id === t2.roomUuid)?.creator_id, host.id);
    assert.equal(intentRow(refused.intent.id).status, "failed");
    assert.equal(intentRow(fresh.intent.id).status, "submitted");

    await recoverElysiumStakes(admin); // twice is harmless
    assert.equal(entriesOf(t2.roomUuid).length, 1);
  });

  const deps = (): QueueDeps => ({
    store,
    reader,
    signers: { relayer: createWalletClient({ account: privateKeyToAccount(relayerKey), chain: foundry, transport }) as unknown as Signer },
    chainId: foundry.id,
  });

  function fakeRow(key: string): Omit<TxRow, "id" | "created_at" | "updated_at"> {
    return {
      idempotency_key: key, chain_id: foundry.id, role: "relayer", kind: "stake", from_address: privateKeyToAccount(generatePrivateKey()).address, // not the relayer: its made-up nonce must not touch the real queue
      to_address: cfg.rooms, data: "0x", value_wei: "0", nonce: null, gas_limit: null, max_fee_per_gas: null, max_priority_fee_per_gas: null,
      tx_hash: null, replaced_hashes: [], status: "queued", attempts: 0, last_error: null, block_number: null, room_id: null, user_id: null,
      ref: {}, sent_at: null, confirmed_at: null,
    } as unknown as Omit<TxRow, "id" | "created_at" | "updated_at">;
  }

  it("settles, mirrors payouts, records fees as Elysium, and the host and Rivaly collect them exactly", async () => {
    const host = await newUser();
    const backer = await newUser();
    const rival = await newUser();
    const c = await createRoom(host, "yes", 4_000);
    assert.ok(c.res.ok);
    const roomId = c.terms.roomUuid;
    assert.ok((await join(backer, roomId, "yes", 2_000)).res.ok);
    assert.ok((await join(rival, roomId, "no", 6_000)).res.ok);
    const room = { id: roomId, creator_id: host.id };

    await warp(3_700); // past kick-off
    assert.equal(await payElysiumRoom(admin, room, "yes", Date.now()), "paying", "result posted, window open");
    await warp(31 * 60);
    const hostBefore = await usdc(host.account.address);
    assert.equal(await payElysiumRoom(admin, room, "yes", Date.now()), "settled");

    // profit 6000 → Rivaly 3% = 180, host 2% = 120; winners split 5700 by stake (4000:2000).
    const entries = entriesOf(roomId);
    const byUser = (u: User) => entries.find((e) => e.user_id === u.id)!;
    assert.deepEqual([byUser(host).is_winner, byUser(host).payout_cents], [true, 4_000 + 3_800]);
    assert.deepEqual([byUser(backer).is_winner, byUser(backer).payout_cents], [true, 2_000 + 1_900]);
    assert.deepEqual([byUser(rival).is_winner, byUser(rival).payout_cents], [false, 0]);
    assert.match(String(byUser(host).payout_tx_signature), /^0x[0-9a-f]{64}$/);
    assert.equal(await usdc(host.account.address), hostBefore + 7_800);
    const fees = db.rows("room_fees").filter((f) => f.room_id === roomId);
    assert.deepEqual(
      fees.map((f) => [f.kind, f.cents, f.chain, f.recipient_id ?? null]).sort(),
      [["host", 120, "elysium", host.id], ["rivaly", 180, "elysium", null]].sort(),
    );
    assert.equal(db.rows("rooms").find((r) => r.id === roomId)?.status, "settled");

    // A second run pays nothing and records nothing new.
    assert.equal(await payElysiumRoom(admin, room, "yes", Date.now()), "settled");
    assert.equal(db.rows("room_fees").filter((f) => f.room_id === roomId).length, 2);
    assert.equal(await usdc(host.account.address), hostBefore + 7_800);

    // Host claim: the ledger must match the contract. A ledger row the chain doesn't have blocks it, and is released.
    const bogusRoom = crypto.randomUUID();
    db.rows("room_fees").push({ room_id: bogusRoom, kind: "host", recipient_id: host.id, cents: 50, chain: "elysium" });
    const blocked = await claimElysiumHostFees(admin, host.id, host.account.address);
    assert.equal(blocked.ok, false);
    const failedClaim = db.rows("fee_claims").find((f) => f.user_id === host.id && f.kind === "host")!;
    assert.equal(failedClaim.status, "failed");
    assert.equal(await hostBalanceCents(host.account.address), 120, "nothing moved");
    db.tables.set("room_fees", db.rows("room_fees").filter((f) => f.room_id !== bogusRoom));

    // A Solana fee row never counts toward an Elysium claim.
    db.rows("room_fees").push({ room_id: crypto.randomUUID(), kind: "host", recipient_id: host.id, cents: 500, chain: "solana" });

    const beforeClaim = await usdc(host.account.address);
    const claim = await claimElysiumHostFees(admin, host.id, host.account.address);
    assert.ok(claim.ok, JSON.stringify(claim));
    assert.deepEqual([claim.ok && claim.cents, claim.ok && claim.landed], [120, true]);
    assert.equal(await usdc(host.account.address), beforeClaim + 120);
    assert.equal(await hostBalanceCents(host.account.address), 0);
    const again = await claimElysiumHostFees(admin, host.id, host.account.address);
    assert.equal(again.ok, false);
    assert.equal(!again.ok && again.quiet, true, "nothing left: quiet, so the Solana result shows");

    // Rivaly's collection goes to the treasury the contract names.
    const treasuryBefore = await usdc(owner.address);
    const booksBefore = await contractBooks();
    const collect = await collectElysiumTreasury(admin, null);
    assert.ok(collect.ok, JSON.stringify(collect));
    assert.equal(collect.ok && collect.cents, booksBefore.treasuryAccruedCents);
    assert.equal(await usdc(owner.address), treasuryBefore + booksBefore.treasuryAccruedCents);
    const booksAfter = await contractBooks();
    assert.equal(booksAfter.treasuryAccruedCents, 0);
    assert.ok(booksAfter.solvent, "contract holds at least what it owes");
  });

  it("stakes with cents: taken, paid and accounted for to the cent", async () => {
    const host = await newUser(10);
    const backer = await newUser(10);
    const rival = await newUser(10);
    const c = await createRoom(host, "yes", stakeToCents("1.50"));
    assert.ok(c.res.ok, JSON.stringify(c.res));
    const roomId = c.terms.roomUuid;
    assert.ok((await join(backer, roomId, "yes", stakeToCents("2.75"))).res.ok);
    assert.ok((await join(rival, roomId, "no", stakeToCents("3.33"))).res.ok);
    assert.deepEqual([await usdc(host.account.address), await usdc(backer.account.address), await usdc(rival.account.address)], [850, 725, 667]);
    for (const [u, side, cents] of [[host, "yes", 150], [backer, "yes", 275], [rival, "no", 333]] as const) {
      const pos = await readPosition(reader, cfg, roomId, u.account.address);
      assert.deepEqual([pos.status, pos.side, pos.amountCents], ["active", side, cents]);
    }

    // A cent under the $1 floor is refused by the contract, and nothing leaves the wallet.
    const under = await newUser(10);
    const refused = await join(under, roomId, "no", stakeToCents("0.99")).then((r) => r.res.ok, () => false);
    assert.equal(refused, false);
    assert.equal(await usdc(under.account.address), 1_000);

    const room = { id: roomId, creator_id: host.id };
    await warp(3_700);
    assert.equal(await payElysiumRoom(admin, room, "yes", Date.now()), "paying");
    await warp(31 * 60);
    assert.equal(await payElysiumRoom(admin, room, "yes", Date.now()), "settled");

    // Profit 333: Rivaly 9 and the host 6 (fees round down). The other 318 splits 150:275,
    // which is 112 and 205, and the cent left over goes to the bigger stake.
    const paid = (u: User) => entriesOf(roomId).find((e) => e.user_id === u.id)!.payout_cents;
    assert.deepEqual([paid(host), paid(backer), paid(rival)], [150 + 112, 275 + 206, 0]);
    assert.deepEqual([await usdc(host.account.address), await usdc(backer.account.address), await usdc(rival.account.address)], [850 + 262, 725 + 481, 667]);
    const fees = db.rows("room_fees").filter((f) => f.room_id === roomId);
    assert.deepEqual(fees.map((f) => [f.kind, f.cents]).sort(), [["host", 6], ["rivaly", 9]]);
    assert.equal(262 + 481 + 6 + 9, 150 + 275 + 333, "every cent of the pool is accounted for");
    assert.ok((await contractBooks()).solvent);
  });

  it("claim recovery: a claim whose request died before sending is released", async () => {
    const user = await newUser();
    db.rows("room_fees").push({ room_id: crypto.randomUUID(), kind: "host", recipient_id: user.id, cents: 300, chain: "elysium" });
    const started = await (admin.rpc("start_host_claim", { p_user: user.id, p_wallet: user.account.address, p_min_cents: 100, p_chain: "elysium" }) as unknown as Promise<{ data: { claim_id: string }[] }>);
    const id = started.data[0].claim_id;
    const claim = db.rows("fee_claims").find((f) => f.id === id)!;
    claim.created_at = new Date(Date.now() - 5 * 60_000).toISOString();
    await recoverElysiumClaims(admin);
    assert.equal(claim.status, "failed", "released back to claimable");
  });

  // ── Breaking it on purpose ──────────────────────────────────────

  /** A settled-ready room: host YES 30, rival NO 10, past kick-off, result posted, window passed. */
  async function roomReadyToPay() {
    const host = await newUser();
    const rival = await newUser();
    const c = await createRoom(host, "yes", 3_000);
    assert.ok(c.res.ok);
    const roomId = c.terms.roomUuid;
    assert.ok((await join(rival, roomId, "no", 1_000)).res.ok);
    const room = { id: roomId, creator_id: host.id };
    await warp(3_700);
    assert.equal(await payElysiumRoom(admin, room, "yes", Date.now()), "paying");
    await warp(31 * 60);
    return { host, rival, room, roomId };
  }

  it("two settlement runs at once pay every winner exactly once", async () => {
    const { host, rival, room, roomId } = await roomReadyToPay();
    const before = await usdc(host.account.address);
    const runs = await Promise.all([payElysiumRoom(admin, room, "yes", Date.now()), payElysiumRoom(admin, room, "yes", Date.now())]);
    // At least one finishes; the other may still see it in flight. A third run settles whatever's left.
    if (!runs.includes("settled")) assert.equal(await payElysiumRoom(admin, room, "yes", Date.now()), "settled");
    assert.equal(await payElysiumRoom(admin, room, "yes", Date.now()), "settled");
    // profit 1000 → 3% + 2% = 50 in fees; the host gets 3000 + 950.
    assert.equal(await usdc(host.account.address), before + 3_950);
    assert.equal(await usdc(rival.account.address) < 1_000_00, true);
    assert.equal(db.rows("room_fees").filter((f) => f.room_id === roomId).length, 2, "fees recorded once");
    assert.ok((await contractBooks()).solvent);
  });

  it("the server dies after a payout is mined but before it's recorded: the next run records it and pays nobody twice", async () => {
    const { host, room, roomId } = await roomReadyToPay();
    const before = await usdc(host.account.address);
    // Every queue write that would record a confirmation fails once: the network or database dropping at the worst moment.
    let failures = 0;
    const flaky = Object.create(store) as typeof store;
    flaky.update = async (id, at, patch) => {
      if (patch.status === "confirmed" && failures < 5) {
        failures++;
        throw new Error("connection reset");
      }
      return store.update(id, at, patch);
    };
    setQueueStoreForTests(flaky);
    try {
      await payElysiumRoom(admin, room, "yes", Date.now()).catch(() => "crashed");
    } finally {
      setQueueStoreForTests(store);
    }
    assert.ok(failures > 0, "the failure really happened");
    // The settle cron runs again.
    let state = await payElysiumRoom(admin, room, "yes", Date.now());
    if (state !== "settled") state = await payElysiumRoom(admin, room, "yes", Date.now());
    assert.equal(state, "settled");
    assert.equal(await usdc(host.account.address), before + 3_950, "paid exactly once");
    assert.equal(db.rows("room_fees").filter((f) => f.room_id === roomId).length, 2);
    assert.ok((await contractBooks()).solvent);
  });

  it("the relayer runs out of gas: the stake waits (nothing lost, nothing taken twice) and goes through once it's topped up", async () => {
    const relayer = privateKeyToAccount(relayerKey).address;
    const gas = await reader.getBalance({ address: relayer });
    const host = await newUser();
    const before = await usdc(host.account.address);
    await test.setBalance({ address: relayer, value: BigInt(0) });
    let first: Awaited<ReturnType<typeof createRoom>>;
    try {
      first = await createRoom(host, "yes", 1_000);
      // Honest answer: it's written down and waiting, not failed and not done.
      assert.equal(first.res.ok, false);
      assert.equal(!first.res.ok && first.res.pending, true);
      assert.equal(await usdc(host.account.address), before, "nothing left the wallet yet");
      assert.equal(db.rows("rooms").some((r) => r.id === first.terms.roomUuid), false, "no room yet");
    } finally {
      await test.setBalance({ address: relayer, value: gas });
    }
    // Topped up: the next stake goes straight through, and the waiting one is delivered with it.
    const again = await createRoom(host, "yes", 1_000);
    assert.ok(again.res.ok, JSON.stringify(again.res));
    const waiting = await store.byKey(`stake:${first.intent.id}`);
    assert.equal(waiting?.status, "confirmed");
    // The settle cron finishes the waiting stake: its room is written.
    await warp(4 * 60);
    await recoverElysiumStakes(admin);
    assert.equal(db.rows("rooms").some((r) => r.id === first.terms.roomUuid), true);
    assert.equal(await usdc(host.account.address), before - 2_000, "each stake taken exactly once");
  });

  it("a stake signed too long ago is refused when it finally arrives, and nothing is taken", async () => {
    const host = await newUser();
    const before = await usdc(host.account.address);
    const kickoff = new Date(((await chainNow()) + 3 * 3_600) * 1000).toISOString();
    const terms = newRoomTerms(host.account.address, kickoff, 300, 200, "yes", 1_000);
    const p = await prepare(host, "create", terms, createPayload(terms));
    await warp(11 * 60); // the signature is good for 10 minutes
    const res = await submitElysium(admin, host.id, p.intent, p.sigs);
    assert.equal(res.ok, false);
    assert.equal(await usdc(host.account.address), before);
    assert.equal(db.rows("rooms").some((r) => r.id === terms.roomUuid), false);
  });
});
