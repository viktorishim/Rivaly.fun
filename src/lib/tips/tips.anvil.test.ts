// Tips (flow.ts, draft.ts) against the real RivalyTips, Permit2 and TestUSDC on
// a local chain (anvil), with the queue in memory. The database's own rules are
// tested in tips.db.test.ts; here it is a few lines in memory.
// Skipped unless ANVIL_URL is set. Run with --test-concurrency=1.

import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPublicClient, createTestClient, createWalletClient, http, parseAbi, parseEther, type Address, type Hex, type PublicClient } from "viem";
import { foundry } from "viem/chains";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { rivalyRoomsAbi } from "../chain/abi.ts";
import { PERMIT2_ADDRESS, setChainConfigForTests, type ChainConfig } from "../chain/config.ts";
import { MemoryQueueStore } from "../chain/queue-store.ts";
import { setQueueStoreForTests } from "../chain/stake-flow.ts";
import { destinationProblem } from "../chain/sends.ts";
import { usdcCents } from "../chain/stakes.ts";
import { hashPin } from "../withdraw-pin/hash.ts";
import { encodeTipCall, signTipDraft, tipDraftFromJson, tipKey } from "./draft.ts";
import { prepareTip, recoverTips, submitTip } from "./flow.ts";

const GUARDIAN = "0x00000000000000000000000000000000000000Ad";
const URL = process.env.ANVIL_URL;
const root = new globalThis.URL("../../../", import.meta.url);
const artifact = (name: string) => JSON.parse(readFileSync(new globalThis.URL(`contracts/out/${name}.sol/${name}.json`, root), "utf8")) as { abi: unknown[]; bytecode: { object: Hex } };
type Admin = Parameters<typeof submitTip>[0];
type Person = { id: string; account: PrivateKeyAccount };

describe("tips on a local chain", { skip: !URL && "ANVIL_URL not set" }, () => {
  const transport = http(URL);
  const reader = createPublicClient({ chain: foundry, transport }) as PublicClient;
  const test = createTestClient({ chain: foundry, mode: "anvil", transport });
  const owner = privateKeyToAccount(generatePrivateKey());
  const treasury = privateKeyToAccount(generatePrivateKey()).address;
  const relayerKey = generatePrivateKey();
  let cfg: ChainConfig;

  // The database: people's wallets, the switches, the tips, and one PIN.
  const wallets = new Map<string, string | null>();
  let flags: string[] = [];
  let admins: string[] = [];
  let tips: { id: string; key: string; from: string; to: string; amount: number; fee: number; note: unknown; status: string; tx_hash: string | null }[] = [];
  let mayLookUp = true;
  let pin: { hash: string; approved: string | null } | null = null;
  const one = (data: unknown) => ({ maybeSingle: async () => ({ data, error: null }) });
  const admin = {
    from: (table: string) => ({
      select: () => ({
        // recoverTips: the failed ones, as the table returns them.
        ...(table === "tips" && { eq: (c: string, v: string) => c === "queue_key" ? one(tips.find((t) => t.key === v) ?? null) : { eq: () => ({ gt: () => ({ order: () => ({ limit: async () => ({ error: null,
          data: tips.filter((t) => t.status === "failed").map((t) => ({ id: t.id, from_wallet: wallets.get(t.from), to_wallet: wallets.get(t.to), amount_cents: t.amount, fee_cents: t.fee, queue_key: t.key })) }) }) }) }) } }),
        in: async (_: string, keys: string[]) => ({ data: flags.filter((f) => keys.includes(f)).map((key) => ({ key, enabled: true })), error: null }),
        ...(table !== "tips" && { eq: (_: string, v: string) => one(table === "profiles" ? { evm_wallet_address: wallets.get(v) ?? null } : table === "admins" ? (admins.includes(v) ? { user_id: v } : null) : null) }),
      }),
      update: (patch: object) => ({ eq: (_: string, id: string) => ({ neq: async (_c: string, not: string) => {
        for (const t of tips) if (t.id === id && t.status !== not) Object.assign(t, patch);
        return { error: null };
      } }) }),
      delete: () => ({ eq: async (_: string, id: string) => void (tips = tips.filter((t) => t.id !== id)) }),
    }),
    rpc: async (fn: string, a: Record<string, unknown>) => {
      if (fn === "tip_problem") return { data: a.p_from === a.p_to ? "bad_person" : null, error: null };
      if (fn === "tip_lookup") return { data: mayLookUp, error: null };
      if (fn === "start_tip") {
        if (tips.some((t) => t.key === a.p_queue_key)) return { data: null, error: { code: "23505", message: "duplicate key" } };
        const id = crypto.randomUUID();
        tips.push({ id, key: String(a.p_queue_key), from: String(a.p_from), to: String(a.p_to), amount: Number(a.p_amount_cents), fee: Number(a.p_fee_cents), note: a.p_note, status: "sending", tx_hash: null });
        return { data: id, error: null };
      }
      if (fn === "withdraw_pin_state") return { data: { state: "ready", salt: "00" }, error: null };
      if (fn === "check_withdraw_pin") {
        pin!.approved = a.p_hash === pin!.hash ? String(a.p_withdrawal) : null;
        return { data: pin!.approved ? { state: "approved" } : { state: "wrong", left: 2 }, error: null };
      }
      const ok = pin!.approved === a.p_withdrawal;
      if (ok) pin!.approved = null;
      return { data: ok, error: null };
    },
  } as unknown as Admin;

  const realNow = Date.now.bind(Date);
  let offsetMs = 0;
  const syncClock = async () => {
    offsetMs = Number((await reader.getBlock({ blockTag: "latest" })).timestamp) * 1000 - realNow();
  };
  const ownerWallet = createWalletClient({ account: owner, chain: foundry, transport });
  async function deploy(name: string, args: unknown[]): Promise<Address> {
    const a = artifact(name);
    const hash = await ownerWallet.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args });
    return (await reader.waitForTransactionReceipt({ hash })).contractAddress!;
  }
  async function person(dollars = 0): Promise<Person> {
    const account = privateKeyToAccount(generatePrivateKey());
    const id = crypto.randomUUID();
    wallets.set(id, account.address);
    if (dollars) {
      const hash = await ownerWallet.writeContract({ address: cfg.usdc, abi: artifact("TestUSDC").abi, functionName: "mint", args: [account.address, BigInt(dollars) * BigInt(1_000_000)] });
      await reader.waitForTransactionReceipt({ hash });
    }
    return { id, account };
  }
  const cents = (a: Address) => usdcCents(reader, cfg, a);
  const me = (p: Person) => ({ userId: p.id, wallet: p.account.address });

  async function signed(from: Person, to: Person, paidCents: number, typedPin?: string) {
    const prep = await prepareTip(admin, me(from), { toId: to.id, paidCents }, typedPin);
    assert.ok(prep.ok, JSON.stringify(prep));
    if (!prep.ok) throw new Error();
    const draft = JSON.parse(JSON.stringify(prep.draft)); // as it crosses the network
    return { draft, sigs: await signTipDraft(draft, { paidCents, signer: from.account.address }, (d) => from.account.signTypedData(d)) };
  }

  /** What anyone can do from their own wallet: use up a nonce without paying. */
  async function cancelNonce(p: Person, nonce: bigint) {
    await test.setBalance({ address: p.account.address, value: parseEther("1") });
    const hash = await createWalletClient({ account: p.account, chain: foundry, transport }).writeContract({
      address: PERMIT2_ADDRESS,
      abi: parseAbi(["function invalidateUnorderedNonces(uint256 wordPos, uint256 mask)"]),
      functionName: "invalidateUnorderedNonces",
      args: [nonce >> BigInt(8), BigInt(1) << (nonce & BigInt(255))],
    });
    await reader.waitForTransactionReceipt({ hash });
  }

  before(async () => {
    await test.setAutomine(true);
    const relayer = privateKeyToAccount(relayerKey);
    for (const a of [owner, relayer]) await test.setBalance({ address: a.address, value: parseEther("10") });
    await test.setCode({ address: PERMIT2_ADDRESS, bytecode: readFileSync(new globalThis.URL("contracts/test/fixtures/permit2.runtime.hex", root), "utf8").trim() as Hex });
    const token = await deploy("TestUSDC", [owner.address]);
    const caps = { minStakeCents: BigInt(100), maxStakeCents: BigInt(100_000_000), maxPoolCents: BigInt(10_000_000_000), maxTotalHeldCents: (BigInt(1) << BigInt(64)) - BigInt(1) };
    const someone = privateKeyToAccount(generatePrivateKey()).address;
    const rooms = await deploy("RivalyRooms", [token, PERMIT2_ADDRESS, owner.address, relayer.address, someone, GUARDIAN, treasury, caps]);
    const transfers = await deploy("RivalyTransfers", [token, PERMIT2_ADDRESS, rooms]);
    const contract = await deploy("RivalyTips", [token, PERMIT2_ADDRESS, rooms, treasury]);
    cfg = { chain: foundry, rpcUrl: URL!, usdc: token, rooms, transfers, tips: contract };
    process.env.ELYSIUM_RELAYER_KEY = relayerKey;
    setChainConfigForTests(cfg);
    setQueueStoreForTests(new MemoryQueueStore());
    Date.now = () => realNow() + offsetMs;
    await syncClock();
  });
  beforeEach(() => {
    flags = ["tips"];
    admins = [];
    tips = [];
    pin = null;
    mayLookUp = true;
  });
  after(() => {
    Date.now = realNow;
    setChainConfigForTests(undefined);
    setQueueStoreForTests(null);
    delete process.env.ELYSIUM_RELAYER_KEY;
  });

  it("the sender pays $5, $4.90 arrives, Rivaly gets $0.10, and nobody needs gas", async () => {
    const [kofi, kelechi] = [await person(20), await person()];
    const before = await cents(treasury);
    const { draft, sigs } = await signed(kofi, kelechi, 500);
    assert.ok(tipDraftFromJson(draft).usdcPermit, "a first tip carries the one-time permit");
    const res = await submitTip(admin, me(kofi), { toId: kelechi.id, note: "You called it" }, draft, sigs);
    assert.ok(res.ok, JSON.stringify(res));
    assert.deepEqual([await cents(kofi.account.address), await cents(kelechi.account.address), (await cents(treasury)) - before], [1_500, 490, 10]);
    assert.equal(await reader.getBalance({ address: kofi.account.address }), BigInt(0));
    assert.equal(await cents(cfg.tips!), 0, "the contract keeps nothing");
    assert.deepEqual(tips.map((t) => [t.from, t.to, t.amount, t.fee]), [[kofi.id, kelechi.id, 490, 10]]);

    const next = await signed(kofi, kelechi, 1_000);
    assert.equal(tipDraftFromJson(next.draft).usdcPermit, null, "later tips need one signature");
    assert.ok((await submitTip(admin, me(kofi), { toId: kelechi.id }, next.draft, next.sigs)).ok);
    assert.equal(await cents(kelechi.account.address), 1_470);
  });

  it("the same signed tip sent again, even at the same moment, pays once", async () => {
    const [a, b] = [await person(50), await person()];
    const { draft, sigs } = await signed(a, b, 1_000);
    await Promise.all([1, 2, 3].map(() => submitTip(admin, me(a), { toId: b.id }, draft, sigs)));
    await submitTip(admin, me(a), { toId: b.id }, draft, sigs);
    assert.equal(await cents(b.account.address), 980);
    assert.equal(tips.length, 1);
  });

  it("a tab left open on another account can't tip from the account signed in since", async () => {
    const [shown, signedIn, to] = [await person(50), await person(50), await person()];
    // The server acts as whoever is signed in now; the old tab still holds the first wallet.
    const prep = await prepareTip(admin, me(signedIn), { toId: to.id, paidCents: 500 });
    assert.ok(prep.ok, JSON.stringify(prep));
    if (!prep.ok) return;
    const draft = JSON.parse(JSON.stringify(prep.draft));
    const old = (d: Parameters<typeof shown.account.signTypedData>[0]) => shown.account.signTypedData(d);
    await assert.rejects(signTipDraft(draft, { paidCents: 500, signer: shown.account.address }, old), /doesn't match/);
    // Even if that page signed anyway.
    const sigs = await signTipDraft(draft, { paidCents: 500, signer: signedIn.account.address }, old);
    const res = await submitTip(admin, me(signedIn), { toId: to.id }, draft, sigs);
    assert.match(!res.ok ? res.error : "", /signature didn't match/);
    assert.deepEqual([await cents(shown.account.address), await cents(signedIn.account.address), await cents(to.account.address)], [5_000, 5_000, 0]);
  });

  it("a draft changed after signing is refused and nothing moves", async () => {
    const [a, b, thief] = [await person(50), await person(), await person()];
    const { draft, sigs } = await signed(a, b, 500);
    const tries: [string, unknown][] = [
      [thief.id, { ...draft, to: thief.account.address }],
      [thief.id, draft],
      [b.id, { ...draft, amountCents: 980, feeCents: 20 }],
      [b.id, { ...draft, feeCents: 0 }],
      [b.id, { ...draft, feeCents: 25 }],
      [b.id, { ...draft, tips: cfg.transfers }],
      [b.id, { ...draft, chainId: 1 }],
      [b.id, null],
    ];
    for (const [toId, d] of tries) assert.equal((await submitTip(admin, me(a), { toId }, d, sigs)).ok, false, JSON.stringify(d));
    assert.equal((await submitTip(admin, me(thief), { toId: b.id }, draft, sigs)).ok, false, "someone else's signed tip");
    assert.deepEqual([await cents(a.account.address), await cents(b.account.address), await cents(thief.account.address)], [5_000, 0, 0]);
    assert.equal(tips.length, 0);
  });

  it("the whole balance can go, but no more; nor to yourself, and people with no wallet", async () => {
    const [a, b, none] = [await person(5), await person(), await person()];
    wallets.set(none.id, null);
    assert.equal((await prepareTip(admin, me(a), { toId: b.id, paidCents: 501 })).ok, false);
    assert.ok((await prepareTip(admin, me(a), { toId: b.id, paidCents: 500 })).ok);
    assert.equal((await prepareTip(admin, me(a), { toId: a.id, paidCents: 100 })).ok, false);
    assert.equal((await prepareTip(admin, me(a), { toId: none.id, paidCents: 100 })).ok, false);
    assert.equal((await prepareTip(admin, me(a), { toId: "x' or 1=1", paidCents: 100 })).ok, false);
  });

  it("the person's wallet changing between the two steps stops it", async () => {
    const [a, b, other] = [await person(20), await person(), await person()];
    const { draft, sigs } = await signed(a, b, 500);
    wallets.set(b.id, other.account.address);
    assert.equal((await submitTip(admin, me(a), { toId: b.id }, draft, sigs)).ok, false);
    assert.equal(await cents(a.account.address), 2_000);
  });

  it("switched off, or money paused, nothing goes; admins only means admins only", async () => {
    const [a, b] = [await person(20), await person()];
    const ready = await signed(a, b, 500);
    for (const state of [[], ["tips", "money_paused"], ["tips_admins"]]) {
      flags = state;
      assert.equal((await prepareTip(admin, me(a), { toId: b.id, paidCents: 500 })).ok, false, state.join());
      assert.equal((await submitTip(admin, me(a), { toId: b.id }, ready.draft, ready.sigs)).ok, false, state.join());
    }
    admins = [a.id];
    assert.ok((await submitTip(admin, me(a), { toId: b.id }, ready.draft, ready.sigs)).ok);
    assert.equal(await cents(b.account.address), 490);
  });

  it("with the PIN on, one right PIN sends one tip", async () => {
    process.env.WITHDRAW_PIN_PEPPER = "test-pepper-only-for-these-tests-0123456789";
    const [a, b] = [await person(50), await person()];
    const sneaky = await signed(a, b, 2_000);
    flags = ["tips", "withdraw_pin"];
    pin = { hash: await hashPin(a.id, "4821", "00"), approved: null };
    const ask = await prepareTip(admin, me(a), { toId: b.id, paidCents: 500 });
    assert.ok(!ask.ok && ask.pin?.step === "enter");
    const wrong = await prepareTip(admin, me(a), { toId: b.id, paidCents: 500 }, "0000");
    assert.ok(!wrong.ok && wrong.pin?.step === "enter" && wrong.pin.left === 2);
    const good = await signed(a, b, 500, "4821");
    const other = await submitTip(admin, me(a), { toId: b.id }, sneaky.draft, sneaky.sigs);
    assert.ok(!other.ok && other.pin, "signed, but not the tip the PIN was for");
    assert.equal(tips.length, 0, "a refused tip doesn't count towards the day");
    assert.ok((await submitTip(admin, me(a), { toId: b.id }, good.draft, good.sigs)).ok);
    assert.equal(await cents(b.account.address), 490);
  });

  it("an expired signature is refused", async () => {
    const [a, b] = [await person(20), await person()];
    const { draft, sigs } = await signed(a, b, 500);
    await test.increaseTime({ seconds: 11 * 60 });
    await test.mine({ blocks: 1 });
    await syncClock();
    assert.equal((await submitTip(admin, me(a), { toId: b.id }, draft, sigs)).ok, false);
    assert.equal(await cents(b.account.address), 0);
  });

  it("an address that isn't our contract switches tips off instead of reporting tips that never happened", async () => {
    const [a, b] = [await person(20), await person()];
    const real = await signed(a, b, 500);
    const nowhere = privateKeyToAccount(generatePrivateKey()).address;
    for (const wrong of [nowhere, cfg.rooms]) {
      setChainConfigForTests({ ...cfg, tips: wrong });
      try {
        assert.equal((await prepareTip(admin, me(a), { toId: b.id, paidCents: 500 })).ok, false);
        const draft = { ...real.draft, tips: wrong };
        const sigs = await signTipDraft(draft, { paidCents: 500, signer: a.account.address }, (d) => a.account.signTypedData(d));
        assert.equal((await submitTip(admin, me(a), { toId: b.id }, draft, sigs)).ok, false);
      } finally {
        setChainConfigForTests(cfg);
      }
    }
    assert.equal(tips.length, 0);
  });

  it("a queue that can't take the tip never invites a second one", async () => {
    const [a, b] = [await person(20), await person()];
    const { draft, sigs } = await signed(a, b, 500);
    const broken = new MemoryQueueStore();
    broken.insertIfAbsent = async () => {
      throw new Error("database down");
    };
    const working = new MemoryQueueStore();
    setQueueStoreForTests(broken);
    try {
      const res = await submitTip(admin, me(a), { toId: b.id }, draft, sigs);
      assert.ok(!res.ok && res.pending, JSON.stringify(res));
      // Accepted, but the queue can't be read afterwards: it may still go.
      const lost = new MemoryQueueStore();
      lost.open = async () => {
        throw new Error("database down");
      };
      setQueueStoreForTests(lost);
      const second = await signed(a, b, 500);
      const unsure = await submitTip(admin, me(a), { toId: b.id }, second.draft, second.sigs);
      assert.ok(!unsure.ok && unsure.pending, JSON.stringify(unsure));
      assert.equal(tips.length, 2);
    } finally {
      setQueueStoreForTests(working);
    }
    assert.equal(await cents(b.account.address), 0);
  });

  it("a wallet built to burn gas can't make the relayer pay for it", async () => {
    const [a, b] = [await person(20), await person()];
    const { draft, sigs } = await signed(a, b, 500);
    // Answers "valid" to any signature after about 5 million gas of work.
    await test.setCode({ address: a.account.address, bytecode: "0x620300005b6001900380600457631626ba7e60e01b60005260206000f3" });
    const relayer = privateKeyToAccount(relayerKey).address;
    const before = await reader.getBalance({ address: relayer });
    assert.equal((await submitTip(admin, me(a), { toId: b.id }, draft, sigs)).ok, false);
    assert.equal(await reader.getBalance({ address: relayer }), before);
    assert.equal(await cents(b.account.address), 0);
  });

  it("cancelling the signed nonce first never makes a tip look sent", async () => {
    const [a, b] = [await person(20), await person()];
    const { draft, sigs } = await signed(a, b, 500);
    await cancelNonce(a, tipDraftFromJson(draft).nonce);
    assert.equal((await submitTip(admin, me(a), { toId: b.id }, draft, sigs)).ok, false);
    assert.equal(await cents(b.account.address), 0);
    assert.notEqual(tips[0].status, "sent");
  });

  it("a tip someone else submitted first is reported as sent, with its own transaction", async () => {
    const [a, b] = [await person(20), await person()];
    const { draft, sigs } = await signed(a, b, 500);
    const hash = await ownerWallet.sendTransaction({ to: cfg.tips!, data: encodeTipCall(tipDraftFromJson(draft), sigs) });
    await reader.waitForTransactionReceipt({ hash });
    const res = await submitTip(admin, me(a), { toId: b.id }, draft, sigs);
    assert.ok(res.ok && res.txHash === hash, JSON.stringify(res));
    assert.deepEqual([tips[0].status, tips[0].tx_hash, await cents(b.account.address)], ["sent", hash, 490]);
  });

  it("a tip that landed after we gave up is found later; a cancelled one never is", async () => {
    const [a, b] = [await person(30), await person()];
    const [paid, lost] = [await signed(a, b, 500), await signed(a, b, 500)];
    const hash = await ownerWallet.sendTransaction({ to: cfg.tips!, data: encodeTipCall(tipDraftFromJson(paid.draft), paid.sigs) });
    await reader.waitForTransactionReceipt({ hash });
    tips = [paid, lost].map((t) => ({ id: crypto.randomUUID(), key: tipKey(a.account.address, tipDraftFromJson(t.draft).nonce), from: a.id, to: b.id, amount: 490, fee: 10, note: null, status: "failed", tx_hash: null }));
    await cancelNonce(a, tipDraftFromJson(lost.draft).nonce);
    assert.equal(await recoverTips(admin), 1);
    assert.deepEqual(tips.map((t) => [t.status, t.tx_hash]), [["sent", hash], ["failed", null]]);
    assert.equal(await recoverTips(admin), 0);
  });

  it("tips stop if rooms starts paying another treasury, and nobody can withdraw to the tips contract", async () => {
    const [a, b] = [await person(20), await person()];
    const setTreasury = async (to: Address) => {
      const hash = await ownerWallet.writeContract({ address: cfg.rooms, abi: rivalyRoomsAbi, functionName: "setTreasury", args: [to] });
      await reader.waitForTransactionReceipt({ hash });
    };
    await setTreasury(owner.address);
    offsetMs += 11 * 60_000; // the last check has gone stale
    try {
      assert.equal((await prepareTip(admin, me(a), { toId: b.id, paidCents: 500 })).ok, false);
    } finally {
      await setTreasury(treasury);
      await syncClock();
    }
    assert.ok((await prepareTip(admin, me(a), { toId: b.id, paidCents: 500 })).ok);
    assert.ok(destinationProblem(cfg, a.account.address, cfg.tips!));
  });

  it("a note is cut between characters, never through one", async () => {
    const [a, b] = [await person(20), await person()];
    const { draft, sigs } = await signed(a, b, 500);
    assert.ok((await submitTip(admin, me(a), { toId: b.id, note: `${"a".repeat(79)}🎉⚽️ \u0000\u202e` }, draft, sigs)).ok);
    const note = String(tips[0].note);
    assert.equal(Buffer.from(note, "utf8").toString("utf8"), note);
    assert.ok([...note].length <= 80);
    assert.ok(!/[\u0000\u202e]/.test(note));
  });

  it("someone looking up too many people gets no more wallets", async () => {
    const [a, b] = [await person(20), await person()];
    mayLookUp = false;
    const res = await prepareTip(admin, me(a), { toId: b.id, paidCents: 500 });
    assert.ok(!res.ok);
    assert.ok(!JSON.stringify(res).toLowerCase().includes(b.account.address.slice(2).toLowerCase()));
  });
});
