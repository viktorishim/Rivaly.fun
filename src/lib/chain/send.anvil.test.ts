// Gasless Elysium withdrawals (send-flow.ts, sends.ts) against the real
// RivalyTransfers, Permit2 and TestUSDC on a local chain (anvil), with the
// queue in memory. Users here hold no gas at all: the relayer pays.
// Skipped unless ANVIL_URL is set. Run with --test-concurrency=1 (see queue.anvil.test.ts).

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPublicClient, createTestClient, createWalletClient, http, parseEther, type Address, type Hex, type PublicClient } from "viem";
import { foundry } from "viem/chains";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { PERMIT2_ADDRESS, setChainConfigForTests, type ChainConfig } from "./config.ts";
import { MemoryQueueStore } from "./queue-store.ts";
import { setQueueStoreForTests } from "./stake-flow.ts";
import { prepareSend, submitSend } from "./send-flow.ts";
import { sendDraftFromJson, signSendDraft } from "./sends.ts";
import { usdcCents } from "./stakes.ts";
import { hashPin } from "../withdraw-pin/hash.ts";

// The emergency-stop key: only has to differ from the others here.
const GUARDIAN = "0x00000000000000000000000000000000000000Ad";
const URL = process.env.ANVIL_URL;
const root = new globalThis.URL("../../../", import.meta.url);
const artifact = (name: string) =>
  JSON.parse(readFileSync(new globalThis.URL(`contracts/out/${name}.sol/${name}.json`, root), "utf8")) as { abi: unknown[]; bytecode: { object: Hex } };

const USER = "00000000-0000-4000-8000-000000000001";
type Admin = Parameters<typeof submitSend>[0];

describe("Elysium withdrawals on a local chain", { skip: !URL && "ANVIL_URL not set" }, () => {
  const transport = http(URL);
  const reader = createPublicClient({ chain: foundry, transport }) as PublicClient;
  const test = createTestClient({ chain: foundry, mode: "anvil", transport });
  const owner = privateKeyToAccount(generatePrivateKey());
  const relayerKey = generatePrivateKey();
  const store = new MemoryQueueStore();
  // The queue uses the in-memory store. The database is only asked about the withdrawal PIN's switches: both off here.
  const admin = { from: () => ({ select: () => ({ in: async () => ({ data: [], error: null }) }) }) } as unknown as Admin;
  let cfg: ChainConfig;

  const realNow = Date.now.bind(Date);
  let offsetMs = 0;
  const syncClock = async () => {
    offsetMs = Number((await reader.getBlock({ blockTag: "latest" })).timestamp) * 1000 - realNow();
  };

  async function deploy(name: string, args: unknown[]): Promise<Address> {
    const a = artifact(name);
    const wallet = createWalletClient({ account: owner, chain: foundry, transport });
    const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args });
    return (await reader.waitForTransactionReceipt({ hash })).contractAddress!;
  }

  async function newUser(dollars = 100): Promise<PrivateKeyAccount> {
    const account = privateKeyToAccount(generatePrivateKey());
    const wallet = createWalletClient({ account: owner, chain: foundry, transport });
    const hash = await wallet.writeContract({ address: cfg.usdc, abi: artifact("TestUSDC").abi, functionName: "mint", args: [account.address, BigInt(dollars) * BigInt(1_000_000)] });
    await reader.waitForTransactionReceipt({ hash });
    return account;
  }

  const cents = (a: Address) => usdcCents(reader, cfg, a);
  const someone = () => privateKeyToAccount(generatePrivateKey()).address;

  /** Prepare → sign as the browser does (sends.ts) → submit. */
  async function withdraw(user: PrivateKeyAccount, to: Address, amountCents: number) {
    const prep = await prepareSend(admin, USER, user.address, to, amountCents);
    assert.ok(prep.ok, JSON.stringify(prep));
    if (!prep.ok) throw new Error();
    const draft = JSON.parse(JSON.stringify(prep.draft)); // as it crosses the network
    const sigs = await signSendDraft(draft, { to, amountCents, signer: user.address }, (d) => user.signTypedData(d));
    return { draft, sigs, res: await submitSend(admin, crypto.randomUUID(), user.address, draft, sigs) };
  }

  before(async () => {
    await test.setAutomine(true);
    const relayer = privateKeyToAccount(relayerKey);
    for (const a of [owner, relayer]) await test.setBalance({ address: a.address, value: parseEther("10") });
    await test.setCode({ address: PERMIT2_ADDRESS, bytecode: readFileSync(new globalThis.URL("contracts/test/fixtures/permit2.runtime.hex", root), "utf8").trim() as Hex });
    const token = await deploy("TestUSDC", [owner.address]);
    const caps = { minStakeCents: BigInt(100), maxStakeCents: BigInt(100_000_000), maxPoolCents: BigInt(10_000_000_000), maxTotalHeldCents: (BigInt(1) << BigInt(64)) - BigInt(1) };
    const rooms = await deploy("RivalyRooms", [token, PERMIT2_ADDRESS, owner.address, relayer.address, someone(), GUARDIAN, owner.address, caps]);
    const transfers = await deploy("RivalyTransfers", [token, PERMIT2_ADDRESS, rooms]);
    cfg = { chain: foundry, rpcUrl: URL!, usdc: token, rooms, transfers };

    process.env.ELYSIUM_RELAYER_KEY = relayerKey;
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
  });

  it("a first withdrawal (with the one-time USDC permit) lands, and the user pays no gas", async () => {
    const user = await newUser(100);
    const to = someone();
    const { draft, res } = await withdraw(user, to, 2_550);
    assert.ok(res.ok, JSON.stringify(res));
    assert.ok(sendDraftFromJson(draft).usdcPermit, "first send carries the USDC permit");
    assert.equal(await cents(user.address), 10_000 - 2_550);
    assert.equal(await cents(to), 2_550);
    assert.equal(await reader.getBalance({ address: user.address }), BigInt(0), "the user never held gas");
  });

  it("a later withdrawal needs only one signature", async () => {
    const user = await newUser(50);
    await withdraw(user, someone(), 1_000);
    const to = someone();
    const { draft, res } = await withdraw(user, to, 4_000);
    assert.ok(res.ok, JSON.stringify(res));
    assert.equal(sendDraftFromJson(draft).usdcPermit, null);
    assert.equal(await cents(to), 4_000);
    assert.equal(await cents(user.address), 0);
  });

  it("a wallet built to burn gas can't make the relayer pay for it", async () => {
    const user = await newUser(20);
    const to = someone();
    const prep = await prepareSend(admin, USER, user.address, to, 500);
    assert.ok(prep.ok);
    if (!prep.ok) return;
    const draft = JSON.parse(JSON.stringify(prep.draft));
    const sigs = await signSendDraft(draft, { to, amountCents: 500, signer: user.address }, (d) => user.signTypedData(d));
    // Answers "valid" to any signature after about 5 million gas of work.
    await test.setCode({ address: user.address, bytecode: "0x620300005b6001900380600457631626ba7e60e01b60005260206000f3" });
    const relayer = privateKeyToAccount(relayerKey).address;
    const before = await reader.getBalance({ address: relayer });
    assert.equal((await submitSend(admin, crypto.randomUUID(), user.address, draft, sigs)).ok, false);
    assert.equal(await reader.getBalance({ address: relayer }), before);
    assert.equal(await cents(user.address), 2_000);
  });

  it("submitting the same signed withdrawal twice sends it once", async () => {
    const user = await newUser(100);
    const to = someone();
    const first = await withdraw(user, to, 1_000);
    assert.ok(first.res.ok);
    const again = await submitSend(admin, crypto.randomUUID(), user.address, first.draft, first.sigs);
    assert.ok(again.ok);
    if (first.res.ok && again.ok) assert.equal(again.txHash, first.res.txHash);
    assert.equal(await cents(to), 1_000);
    assert.equal(await cents(user.address), 9_000);
  });

  it("a draft changed after signing (new destination or amount) is refused and nothing moves", async () => {
    const user = await newUser(100);
    const to = someone();
    const prep = await prepareSend(admin, USER, user.address, to, 1_000);
    assert.ok(prep.ok);
    if (!prep.ok) return;
    const draft = JSON.parse(JSON.stringify(prep.draft));
    const sigs = await signSendDraft(draft, { to, amountCents: 1_000, signer: user.address }, (d) => user.signTypedData(d));

    const thief = someone();
    const redirected = await submitSend(admin, crypto.randomUUID(), user.address, { ...draft, to: thief }, sigs);
    assert.equal(redirected.ok, false);
    const bigger = { ...draft, transfer: { ...draft.transfer, amount: "90000000n" } };
    assert.equal((await submitSend(admin, crypto.randomUUID(), user.address, bigger, sigs)).ok, false);
    assert.equal(await cents(thief), 0);
    assert.equal(await cents(user.address), 10_000);
  });

  it("a tab left open on another account can't withdraw from the account signed in since", async () => {
    const [shown, signedIn] = [await newUser(50), await newUser(50)];
    const to = someone();
    const prep = await prepareSend(admin, USER, signedIn.address, to, 1_000);
    assert.ok(prep.ok, JSON.stringify(prep));
    if (!prep.ok) return;
    const draft = JSON.parse(JSON.stringify(prep.draft));
    const old = (d: Parameters<typeof shown.signTypedData>[0]) => shown.signTypedData(d);
    await assert.rejects(signSendDraft(draft, { to, amountCents: 1_000, signer: shown.address }, old), /doesn't match/);
    const sigs = await signSendDraft(draft, { to, amountCents: 1_000, signer: signedIn.address }, old);
    const res = await submitSend(admin, crypto.randomUUID(), signedIn.address, draft, sigs);
    assert.match(!res.ok ? res.error : "", /signature didn't match/);
    assert.deepEqual([await cents(shown.address), await cents(signedIn.address), await cents(to)], [5_000, 5_000, 0]);
  });

  it("one user can't submit another user's wallet as theirs", async () => {
    const victim = await newUser(100);
    const attacker = await newUser(1);
    const prep = await prepareSend(admin, USER, victim.address, attacker.address, 5_000);
    assert.ok(prep.ok);
    if (!prep.ok) return;
    const draft = JSON.parse(JSON.stringify(prep.draft));
    // The attacker signs with their own key; the draft says the victim's wallet.
    const sigs = { send: await attacker.signTypedData({ domain: {}, types: { X: [{ name: "a", type: "uint256" }] }, primaryType: "X", message: { a: BigInt(1) } }) };
    assert.equal((await submitSend(admin, crypto.randomUUID(), attacker.address, draft, sigs)).ok, false, "owner isn't the attacker's wallet");
    assert.equal((await submitSend(admin, crypto.randomUUID(), victim.address, draft, sigs)).ok, false, "signature isn't the victim's");
    assert.equal(await cents(victim.address), 10_000);
  });

  it("more than the balance, a bad address or a Rivaly contract is refused before signing", async () => {
    const user = await newUser(10);
    for (const [to, amount] of [
      [someone(), 1_001],
      ["0x1234", 100],
      [cfg.rooms, 100],
      [cfg.transfers, 100],
      [user.address, 100],
    ] as const) {
      const prep = await prepareSend(admin, USER, user.address, to, amount);
      assert.equal(prep.ok, false, `${to} ${amount}`);
    }
    assert.equal(await cents(user.address), 1_000);
  });

  it("a balance spent between prepare and submit gets a clear refusal, not a failed send", async () => {
    const user = await newUser(10);
    const to = someone();
    const prep = await prepareSend(admin, USER, user.address, to, 1_000);
    assert.ok(prep.ok);
    if (!prep.ok) return;
    const draft = JSON.parse(JSON.stringify(prep.draft));
    const sigs = await signSendDraft(draft, { to, amountCents: 1_000, signer: user.address }, (d) => user.signTypedData(d));
    assert.ok((await withdraw(user, someone(), 500)).res.ok);
    const res = await submitSend(admin, crypto.randomUUID(), user.address, draft, sigs);
    assert.deepEqual(res, { ok: false, error: "That's more than this wallet holds." });
    assert.equal(await cents(to), 0);
  });

  it("an expired signature is refused", async () => {
    const user = await newUser(10);
    const to = someone();
    const prep = await prepareSend(admin, USER, user.address, to, 100);
    assert.ok(prep.ok);
    if (!prep.ok) return;
    const draft = JSON.parse(JSON.stringify(prep.draft));
    const sigs = await signSendDraft(draft, { to, amountCents: 100, signer: user.address }, (d) => user.signTypedData(d));
    await test.increaseTime({ seconds: 11 * 60 });
    await test.mine({ blocks: 1 });
    await syncClock();
    const res = await submitSend(admin, crypto.randomUUID(), user.address, draft, sigs);
    assert.equal(res.ok, false);
    assert.equal(await cents(to), 0);
  });

  it("the browser refuses to sign a draft that isn't what the user typed", async () => {
    const user = await newUser(10);
    const to = someone();
    const prep = await prepareSend(admin, USER, user.address, to, 100);
    assert.ok(prep.ok);
    if (!prep.ok) return;
    let signed = false;
    const sign = async () => {
      signed = true;
      return "0x" as Hex;
    };
    await assert.rejects(signSendDraft(prep.draft, { to: someone(), amountCents: 100, signer: user.address }, sign));
    await assert.rejects(signSendDraft(prep.draft, { to, amountCents: 200, signer: user.address }, sign));
    await assert.rejects(signSendDraft(prep.draft, { to, amountCents: 100, signer: someone() }, sign));
    assert.equal(signed, false);
  });

  it("with the withdrawal PIN on, nothing moves without it, and one PIN moves one withdrawal", async () => {
    // The PIN's database rules are tested in lib/withdraw-pin; here they're a
    // few lines in memory, so this covers the path the money takes.
    process.env.WITHDRAW_PIN_PEPPER = "test-pepper-only-for-these-tests-0123456789";
    const salt = "00";
    const right = await hashPin(USER, "4821", salt);
    let approved: string | null = null;
    const pinned = {
      from: () => ({ select: () => ({ in: async () => ({ data: [{ key: "withdraw_pin", enabled: true }], error: null }) }) }),
      rpc: async (fn: string, a: { p_hash: string; p_withdrawal: string }) => {
        if (fn === "withdraw_pin_state") return { data: { state: "ready", salt }, error: null };
        if (fn === "check_withdraw_pin") {
          approved = a.p_hash === right ? a.p_withdrawal : null;
          return { data: approved ? { state: "approved" } : { state: "wrong", left: 2 }, error: null };
        }
        const ok = approved === a.p_withdrawal;
        if (ok) approved = null;
        return { data: ok, error: null };
      },
    } as unknown as Admin;
    const user = await newUser(50);
    const to = someone();
    const sign = (draft: unknown, amountCents: number) => signSendDraft(draft, { to, amountCents, signer: user.address }, (d) => user.signTypedData(d));

    // No PIN, wrong PIN: no draft to sign.
    assert.deepEqual((await prepareSend(pinned, USER, user.address, to, 500)) as object, { ok: false, error: "Enter your withdrawal PIN.", pin: { step: "enter" } });
    const wrong = await prepareSend(pinned, USER, user.address, to, 500, "0000");
    assert.ok(!wrong.ok && wrong.pin?.step === "enter" && wrong.pin.left === 2);

    // A draft made some other way, properly signed by the wallet, is still refused.
    const sneaky = await prepareSend(admin, USER, user.address, to, 2_000);
    assert.ok(sneaky.ok);
    if (!sneaky.ok) return;
    const sneakySigs = await sign(sneaky.draft, 2_000);
    const refused = await submitSend(pinned, USER, user.address, sneaky.draft, sneakySigs);
    assert.ok(!refused.ok && refused.pin?.step === "enter");
    assert.equal(await cents(to), 0);

    // The right PIN for one withdrawal doesn't cover the other, and works once.
    const good = await prepareSend(pinned, USER, user.address, to, 500, "4821");
    assert.ok(good.ok);
    if (!good.ok) return;
    assert.ok(!(await submitSend(pinned, USER, user.address, sneaky.draft, sneakySigs)).ok);
    const sigs = await sign(good.draft, 500);
    assert.ok((await submitSend(pinned, USER, user.address, good.draft, sigs)).ok);
    assert.equal(await cents(to), 500);
    assert.ok(!(await submitSend(pinned, USER, user.address, good.draft, sigs)).ok);
    assert.equal(await cents(to), 500);

    // The check itself failing refuses too.
    const broken = { from: () => ({ select: () => ({ in: async () => ({ data: null, error: { code: "57014", message: "timeout" } }) }) }) } as unknown as Admin;
    assert.ok(!(await prepareSend(broken, USER, user.address, to, 100, "4821")).ok);
    assert.ok(!(await submitSend(broken, USER, user.address, sneaky.draft, sneakySigs)).ok);
    assert.equal(await cents(to), 500);
  });
});
