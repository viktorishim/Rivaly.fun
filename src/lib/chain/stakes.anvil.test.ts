// Stakes end to end against a local chain (anvil): the real RivalyRooms and
// Test USDC from contracts/out, the canonical Permit2 at its usual address, a
// user who holds no gas, and the relayer sending through the queue. Skipped
// unless ANVIL_URL is set (see queue.anvil.test.ts). Build contracts first.

import { describe, it, before } from "node:test";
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
  type PublicClient,
} from "viem";
import { foundry } from "viem/chains";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { PERMIT2_ADDRESS, type ChainConfig } from "./config.ts";
import { MemoryQueueStore } from "./queue-store.ts";
import { settleJob, type QueueDeps, type Signer } from "./queue.ts";
import {
  draftFromJson,
  draftStake,
  draftToJson,
  encodeRefundCall,
  encodeStakeCall,
  readPosition,
  ROOM_EXPIRY_SECONDS,
  stakeMessages,
  StakeError,
  usdcCents,
  type RoomTerms,
} from "./stakes.ts";

// The emergency-stop key: only has to differ from the others here.
const GUARDIAN = "0x00000000000000000000000000000000000000Ad";
const URL = process.env.ANVIL_URL;
const root = new globalThis.URL("../../../", import.meta.url);
const artifact = (name: string) =>
  JSON.parse(readFileSync(new globalThis.URL(`contracts/out/${name}.sol/${name}.json`, root), "utf8")) as {
    abi: unknown[];
    bytecode: { object: Hex };
  };

describe("stakes on a local chain", { skip: !URL && "ANVIL_URL not set" }, () => {
  const transport = http(URL);
  const reader = createPublicClient({ chain: foundry, transport }) as PublicClient;
  const test = createTestClient({ chain: foundry, mode: "anvil", transport });
  const owner = privateKeyToAccount(generatePrivateKey());
  const relayer = privateKeyToAccount(generatePrivateKey());
  const host = privateKeyToAccount(generatePrivateKey()).address;
  let cfg: ChainConfig;
  let deps: QueueDeps;

  async function deploy(name: string, args: unknown[]): Promise<Address> {
    const a = artifact(name);
    const wallet = createWalletClient({ account: owner, chain: foundry, transport });
    const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args });
    const receipt = await reader.waitForTransactionReceipt({ hash });
    assert.ok(receipt.contractAddress, `${name} deployed`);
    return receipt.contractAddress;
  }

  async function newUser(dollars: number) {
    const user = privateKeyToAccount(generatePrivateKey());
    const usdc = artifact("TestUSDC");
    const wallet = createWalletClient({ account: owner, chain: foundry, transport });
    const hash = await wallet.writeContract({
      address: cfg.usdc,
      abi: usdc.abi,
      functionName: "mint",
      args: [user.address, BigInt(dollars) * BigInt(1_000_000)],
    });
    await reader.waitForTransactionReceipt({ hash });
    return user;
  }

  async function chainNow() {
    return Number((await reader.getBlock({ blockTag: "latest" })).timestamp);
  }

  async function termsFor(roomUuid: string, side: "yes" | "no", amountCents: number): Promise<RoomTerms> {
    const now = await chainNow();
    const lockAt = now + 3600;
    return { roomUuid, side, amountCents, host, rivalyBps: 300, hostBps: 200, lockAt, expiresAt: lockAt + ROOM_EXPIRY_SECONDS };
  }

  before(async () => {
    await test.setAutomine(true);
    await test.setBalance({ address: owner.address, value: parseEther("10") });
    await test.setBalance({ address: relayer.address, value: parseEther("10") });
    const permit2 = readFileSync(new globalThis.URL("contracts/test/fixtures/permit2.runtime.hex", root), "utf8").trim() as Hex;
    await test.setCode({ address: PERMIT2_ADDRESS, bytecode: permit2 });

    const usdc = await deploy("TestUSDC", [owner.address]);
    const caps = {
      minStakeCents: BigInt(100),
      maxStakeCents: BigInt(100_000_000),
      maxPoolCents: BigInt(10_000_000_000),
      maxTotalHeldCents: (BigInt(1) << BigInt(64)) - BigInt(1),
    };
    const resolver = privateKeyToAccount(generatePrivateKey()).address;
    const rooms = await deploy("RivalyRooms", [usdc, PERMIT2_ADDRESS, owner.address, relayer.address, resolver, GUARDIAN, owner.address, caps]);
    cfg = { chain: foundry, rpcUrl: URL!, usdc, rooms, transfers: owner.address };
    const signer = createWalletClient({ account: relayer, chain: foundry, transport }) as unknown as Signer;
    deps = { store: new MemoryQueueStore(), reader, signers: { relayer: signer }, chainId: foundry.id, maxPreflightAttempts: 1 };
  });

  it("first stake: one-time USDC permit + stake, sent by the relayer, user pays no gas", async () => {
    const user = await newUser(100);
    const room = crypto.randomUUID();
    const draft = await draftStake(reader, cfg, user.address, await termsFor(room, "yes", 2_500), await chainNow());
    assert.ok(draft.usdcPermit, "first stake needs the USDC permit");

    // The draft is stored with the intent as JSON and read back at submit.
    const stored = draftFromJson(JSON.parse(JSON.stringify(draftToJson(draft))));
    assert.deepEqual(stored, draft);

    const msgs = stakeMessages(stored);
    const sigs = { stake: await user.signTypedData(msgs.stake), usdcPermit: await user.signTypedData(msgs.usdcPermit!) };
    assert.ok(await reader.verifyTypedData({ ...msgs.stake, address: user.address, signature: sigs.stake }));

    const row = await settleJob(deps, { key: `stake:${room}`, role: "relayer", kind: "stake", to: cfg.rooms, data: encodeStakeCall(stored, sigs) });
    assert.equal(row.status, "confirmed", row.last_error ?? "");
    assert.deepEqual(await readPosition(reader, cfg, room, user.address), { status: "active", side: "yes", amountCents: 2_500 });
    assert.equal(await usdcCents(reader, cfg, user.address), 7_500);
    assert.equal(await reader.getBalance({ address: user.address }), BigInt(0), "user never needed gas");
  });

  it("later stakes skip the permit, and a stake can be refunded before kick-off", async () => {
    const user = await newUser(100);
    const first = crypto.randomUUID();
    let d = await draftStake(reader, cfg, user.address, await termsFor(first, "no", 1_000), await chainNow());
    let m = stakeMessages(d);
    await settleJob(deps, {
      key: `stake:${first}`, role: "relayer", kind: "stake", to: cfg.rooms,
      data: encodeStakeCall(d, { stake: await user.signTypedData(m.stake), usdcPermit: await user.signTypedData(m.usdcPermit!) }),
    });

    const room = crypto.randomUUID();
    d = await draftStake(reader, cfg, user.address, await termsFor(room, "no", 4_000), await chainNow());
    assert.equal(d.usdcPermit, null, "allowance already set");
    m = stakeMessages(d);
    const row = await settleJob(deps, { key: `stake:${room}`, role: "relayer", kind: "stake", to: cfg.rooms, data: encodeStakeCall(d, { stake: await user.signTypedData(m.stake) }) });
    assert.equal(row.status, "confirmed", row.last_error ?? "");
    assert.equal(await usdcCents(reader, cfg, user.address), 5_000);

    const refund = await settleJob(deps, { key: `refund:${room}`, role: "relayer", kind: "stake_refund", to: cfg.rooms, data: encodeRefundCall(room, user.address) });
    assert.equal(refund.status, "confirmed", refund.last_error ?? "");
    assert.equal((await readPosition(reader, cfg, room, user.address)).status, "refunded");
    assert.equal(await usdcCents(reader, cfg, user.address), 9_000, "the $40 is back");
  });

  it("refuses a stake whose terms were changed after the user signed", async () => {
    const user = await newUser(100);
    const room = crypto.randomUUID();
    const d = await draftStake(reader, cfg, user.address, await termsFor(room, "yes", 1_000), await chainNow());
    const m = stakeMessages(d);
    const sigs = { stake: await user.signTypedData(m.stake), usdcPermit: await user.signTypedData(m.usdcPermit!) };
    const tampered = { ...d, terms: { ...d.terms, amountCents: BigInt(5_000) }, transfer: { ...d.transfer, amount: BigInt(50_000_000) } };

    const row = await settleJob(deps, { key: `stake:${room}`, role: "relayer", kind: "stake", to: cfg.rooms, data: encodeStakeCall(tampered, sigs) });
    assert.equal(row.status, "cancelled", "never sent");
    assert.equal(row.nonce, null);
    assert.equal((await readPosition(reader, cfg, room, user.address)).status, "none");
    assert.equal(await usdcCents(reader, cfg, user.address), 10_000, "no money moved");
  });

  it("checks the room's terms before asking anyone to sign", async () => {
    const user = await newUser(1);
    const now = await chainNow();
    const t = await termsFor(crypto.randomUUID(), "yes", 500);
    await assert.rejects(draftStake(reader, cfg, user.address, { ...t, amountCents: 50 }, now), StakeError);
    await assert.rejects(draftStake(reader, cfg, user.address, { ...t, lockAt: now - 1 }, now), StakeError);
    await assert.rejects(draftStake(reader, cfg, user.address, { ...t, rivalyBps: 500, hostBps: 200 }, now), StakeError);
    await assert.rejects(draftStake(reader, cfg, user.address, { ...t, expiresAt: t.lockAt + 3600 }, now), StakeError);
    await assert.rejects(draftStake(reader, cfg, user.address, { ...t, roomUuid: "not-a-uuid" }, now), StakeError);
  });
});
