// The Approvals page's logic (safe.ts) and the Hold button (hold.ts) against a
// local chain, with the real Safe contracts owning RivalyRooms.
// Skipped unless ANVIL_URL is set (see queue.anvil.test.ts).

import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  getAddress,
  parseAbi,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeFunctionData,
  http,
  parseEther,
  type Address,
  type Hex,
  type PrivateKeyAccount,
  type PublicClient,
} from "viem";
import { foundry } from "viem/chains";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { PERMIT2_ADDRESS, type ChainConfig } from "./config.ts";
import { MemoryQueueStore } from "./queue-store.ts";
import { settleJob, type QueueDeps, type Signer } from "./queue.ts";
import { draftStake, encodeStakeCall, ROOM_EXPIRY_SECONDS, stakeMessages, usdcCents } from "./stakes.ts";
import { payRoomOnChain } from "./rooms.ts";
import { holdRoom } from "./hold.ts";
import { payoutStatus } from "./payout-status.ts";
import {
  approvalHash,
  approvalMessage,
  approvers,
  buildCall,
  decodeProposal,
  describeCall,
  encodeProposal,
  executeArgs,
  packSignatures,
  proposalProblem,
  readSafeState,
  safeAbi,
  tryCall,
  type OwnerAction,
  type Proposal,
  type SafeState,
} from "./safe.ts";

const FACTORY: Address = "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67";
const SINGLETON: Address = "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762";
const ZERO: Address = "0x0000000000000000000000000000000000000000";
const safeSetupAbi = parseAbi([
  "function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)",
  "function createProxyWithNonce(address singleton, bytes initializer, uint256 salt) returns (address)",
]);
const URL = process.env.ANVIL_URL;
const root = new globalThis.URL("../../../", import.meta.url);
const artifact = (name: string) =>
  JSON.parse(readFileSync(new globalThis.URL(`contracts/out/${name}.sol/${name}.json`, root), "utf8")) as { abi: unknown[]; bytecode: { object: Hex } };

describe("owner approvals on a local chain", { skip: !URL && "ANVIL_URL not set" }, () => {
  const transport = http(URL);
  const reader = createPublicClient({ chain: foundry, transport }) as PublicClient;
  const test = createTestClient({ chain: foundry, mode: "anvil", transport });
  const owner = privateKeyToAccount(generatePrivateKey());
  const relayer = privateKeyToAccount(generatePrivateKey());
  const resolver = privateKeyToAccount(generatePrivateKey());
  const guardian = privateKeyToAccount(generatePrivateKey());
  const host = privateKeyToAccount(generatePrivateKey()).address;
  let cfg: ChainConfig;
  let deps: QueueDeps;
  const device = [1, 2, 3].map(() => privateKeyToAccount(generatePrivateKey()));
  let safe: Address;

  const now = async () => Number((await reader.getBlock({ blockTag: "latest" })).timestamp);
  const warp = async (seconds: number) => {
    await test.increaseTime({ seconds });
    await test.mine({ blocks: 1 });
  };

  async function deploy(name: string, args: unknown[]): Promise<Address> {
    const a = artifact(name);
    const wallet = createWalletClient({ account: owner, chain: foundry, transport });
    const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args });
    return (await reader.waitForTransactionReceipt({ hash })).contractAddress!;
  }

  async function newUser(): Promise<PrivateKeyAccount> {
    const user = privateKeyToAccount(generatePrivateKey());
    const wallet = createWalletClient({ account: owner, chain: foundry, transport });
    const hash = await wallet.writeContract({ address: cfg.usdc, abi: artifact("TestUSDC").abi, functionName: "mint", args: [user.address, BigInt(100_000_000)] });
    await reader.waitForTransactionReceipt({ hash });
    return user;
  }

  async function stake(room: string, lockAt: number, user: PrivateKeyAccount, side: "yes" | "no", cents: number) {
    const t = { roomUuid: room, side, amountCents: cents, host, rivalyBps: 300, hostBps: 200, lockAt, expiresAt: lockAt + ROOM_EXPIRY_SECONDS };
    const d = await draftStake(reader, cfg, user.address, t, await now());
    const m = stakeMessages(d);
    const sigs = { stake: await user.signTypedData(m.stake), usdcPermit: m.usdcPermit ? await user.signTypedData(m.usdcPermit) : null };
    const row = await settleJob(deps, { key: `stake:${room}:${user.address}`, role: "relayer", kind: "stake", to: cfg.rooms, data: encodeStakeCall(d, sigs) });
    assert.equal(row.status, "confirmed", row.last_error ?? "");
  }

  before(async () => {
    await test.setAutomine(true);
    for (const a of [owner, relayer, resolver, guardian, ...device]) await test.setBalance({ address: a.address, value: parseEther("10") });
    await test.setCode({ address: PERMIT2_ADDRESS, bytecode: readFileSync(new globalThis.URL("contracts/test/fixtures/permit2.runtime.hex", root), "utf8").trim() as Hex });
    const usdc = await deploy("TestUSDC", [owner.address]);
    const caps = { minStakeCents: BigInt(100), maxStakeCents: BigInt(100_000_000), maxPoolCents: BigInt(10_000_000_000), maxTotalHeldCents: (BigInt(1) << BigInt(64)) - BigInt(1) };
    // The real Safe 1.4.1 contracts, as they are on Elysium.
    const code = (name: string) => readFileSync(new globalThis.URL(`contracts/test/fixtures/${name}.runtime.hex`, root), "utf8").trim() as Hex;
    await test.setCode({ address: FACTORY, bytecode: code("safe-1.4.1-factory") });
    await test.setCode({ address: SINGLETON, bytecode: code("safe-1.4.1-l2") });
    const setup = encodeFunctionData({ abi: safeSetupAbi, functionName: "setup", args: [device.map((d) => d.address), BigInt(2), ZERO, "0x", ZERO, ZERO, BigInt(0), ZERO] });
    const make = { address: FACTORY, abi: safeSetupAbi, functionName: "createProxyWithNonce", args: [SINGLETON, setup, BigInt(1)] } as const;
    safe = getAddress((await reader.simulateContract({ ...make, account: owner })).result);
    await reader.waitForTransactionReceipt({ hash: await createWalletClient({ account: owner, chain: foundry, transport }).writeContract(make) });
    const rooms = await deploy("RivalyRooms", [usdc, PERMIT2_ADDRESS, safe, relayer.address, resolver.address, guardian.address, safe, caps]);
    cfg = { chain: foundry, rpcUrl: URL!, usdc, rooms, transfers: owner.address };
    const signer = (a: PrivateKeyAccount) => createWalletClient({ account: a, chain: foundry, transport }) as unknown as Signer;
    deps = { store: new MemoryQueueStore(), reader, signers: { relayer: signer(relayer), resolver: signer(resolver), guardian: signer(guardian) }, chainId: foundry.id, maxPreflightAttempts: 1 };
  });

  const state = () => readSafeState(reader, { chainId: foundry.id, rooms: cfg.rooms, usdc: cfg.usdc });
  const propose = (s: SafeState, a: OwnerAction): Proposal => ({ ...buildCall(s, a), chainId: foundry.id, safe: s.safe, nonce: s.nonce, signatures: [] });

  /** Sends it as `sender`, on top of whatever signatures it carries. */
  async function execute(p: Proposal, sender: PrivateKeyAccount) {
    const s = await state();
    const sigs = packSignatures(await approvers(p, s.owners), sender.address, s.threshold);
    const wallet = createWalletClient({ account: sender, chain: foundry, transport });
    const hash = await wallet.writeContract({ address: s.safe, abi: safeAbi, functionName: "execTransaction", args: executeArgs(p, sigs) });
    assert.equal((await reader.waitForTransactionReceipt({ hash })).status, "success");
  }

  /** Both steps, the way the page does them: one owner signs, the link travels, another sends. */
  async function approve(a: OwnerAction, first = device[0], second = device[1]) {
    const p = propose(await state(), a);
    assert.equal(await tryCall(reader, await state(), p), null);
    const signed = { ...p, signatures: [await first.signTypedData(approvalMessage(p))] };
    const arrived = decodeProposal(`https://www.rivaly.fun/admin/approvals#a=${encodeProposal(signed)}`)!;
    assert.deepEqual(arrived, { ...signed, data: signed.data.toLowerCase() });
    await execute(arrived, second);
    return arrived;
  }

  async function wrongResult() {
    const room = crypto.randomUUID();
    const lockAt = (await now()) + 3600;
    const [a, b] = [await newUser(), await newUser()];
    await stake(room, lockAt, a, "yes", 1_000);
    await stake(room, lockAt, b, "no", 1_000);
    await warp(3700);
    const r = await payRoomOnChain(deps, cfg, room, "no", await now());
    assert.equal(r.state === "waiting" && r.outcome, "no");
    return { room, a, b };
  }

  it("a wrong result: held, corrected by two owners, released, and the right side paid", async () => {
    const { room, a, b } = await wrongResult();
    const held = await holdRoom(deps, cfg, room, await now());
    assert.equal(held.ok && !held.already, true);
    const again = await holdRoom(deps, cfg, room, await now());
    assert.equal(again.ok && again.already, true, "a second tap changes nothing");

    await warp(2 * 3600);
    assert.equal((await payRoomOnChain(deps, cfg, room, "no", await now())).state, "waiting", "still held after 2 hours");
    await approve({ kind: "correct", roomId: room, outcome: "yes" });
    assert.equal((await payoutStatus(reader, cfg.rooms, room, await now()))?.outcome, "yes");
    await approve({ kind: "release", roomId: room }, device[2], device[0]);
    const paid = await payRoomOnChain(deps, cfg, room, "no", await now());
    assert.equal(paid.state === "paid" && paid.outcome, "yes");
    assert.equal(await usdcCents(reader, cfg, a.address), 10_950);
    assert.equal(await usdcCents(reader, cfg, b.address), 9_000);
  });

  it("can be held again after a release inside the same 30 minutes, and never later", async () => {
    const { room } = await wrongResult();
    assert.equal((await holdRoom(deps, cfg, room, await now())).ok, true);
    await approve({ kind: "release", roomId: room });
    assert.equal((await holdRoom(deps, cfg, room, await now())).ok, true);
    assert.equal((await payoutStatus(reader, cfg.rooms, room, await now()))?.held, true);

    const late = await wrongResult();
    await warp(31 * 60);
    const r = await holdRoom(deps, cfg, late.room, await now());
    assert.match(r.ok ? "" : r.error, /Too late/);
    const none = await holdRoom(deps, cfg, crypto.randomUUID(), await now());
    assert.match(none.ok ? "" : none.error, /isn't on the contract/);
    const { guardian: _, ...signers } = deps.signers;
    void _;
    const noKey = await holdRoom({ ...deps, signers }, cfg, room, await now());
    assert.match(noKey.ok ? "" : noKey.error, /guardian key/);
  });

  it("one owner, or a stranger, is never enough", async () => {
    const s = await state();
    const p = propose(s, { kind: "stakes", on: false });
    assert.equal(
      approvalHash(p),
      await reader.readContract({ address: s.safe, abi: safeAbi, functionName: "getTransactionHash", args: [p.to, BigInt(0), p.data, 0, BigInt(0), BigInt(0), BigInt(0), ZERO, ZERO, p.nonce] }),
      "the wallet signs exactly what the Safe checks",
    );
    const stranger = privateKeyToAccount(generatePrivateKey());
    const bad = { ...p, signatures: [await stranger.signTypedData(approvalMessage(p)), "0x1234" as Hex] };
    assert.equal((await approvers(bad, s.owners)).size, 0);
    await assert.rejects(execute(bad, device[0]), /Not enough owners/);
    const twice = { ...p, signatures: [await device[0].signTypedData(approvalMessage(p))] };
    await assert.rejects(execute(twice, device[0]), /Not enough owners/, "the same owner twice is one approval");
    // A stranger sending two real approvals without being an owner is refused by the Safe itself.
    const forged = packSignatures(await approvers(twice, s.owners), stranger.address, 2);
    await assert.rejects(reader.simulateContract({ account: stranger, address: s.safe, abi: safeAbi, functionName: "execTransaction", args: executeArgs(p, forged) }));
    // A signature for one action can't be moved to another.
    const moved = { ...propose(s, { kind: "results", on: false }), signatures: twice.signatures };
    assert.equal((await approvers(moved, s.owners)).size, 0);
  });

  it("stops and restarts stakes and results, and an approval works once", async () => {
    const used = await approve({ kind: "stakes", on: false });
    assert.equal((await state()).stakesPaused, true);
    assert.match(proposalProblem(await state(), used)!, /used up/);
    await assert.rejects(execute(used, device[1]));
    await approve({ kind: "stakes", on: true });
    await approve({ kind: "results", on: false });
    await approve({ kind: "results", on: true });
    const s = await state();
    assert.equal(s.stakesPaused || s.resultsPaused, false);
  });

  it("changes limits, keys and owners, and sends only the Safe's own USDC", async () => {
    await approve({ kind: "caps", maxStakeCents: 10_000, maxPoolCents: 200_000, maxTotalHeldCents: 2_000_000 });
    assert.deepEqual((await state()).caps, { minStakeCents: 100, maxStakeCents: 10_000, maxPoolCents: 200_000, maxTotalHeldCents: 2_000_000 });
    const fresh = privateKeyToAccount(generatePrivateKey()).address;
    await approve({ kind: "key", role: "guardian", address: fresh });
    assert.equal((await state()).keys.guardian, fresh);

    const s = await state();
    const newDevice = privateKeyToAccount(generatePrivateKey());
    for (const i of [0, 1, 2]) assert.equal(await tryCall(reader, s, propose(s, { kind: "owner", remove: s.owners[i], add: newDevice.address })), null);
    await approve({ kind: "owner", remove: device[2].address, add: newDevice.address });
    assert.equal((await state()).owners.includes(newDevice.address), true);
    assert.equal((await state()).owners.includes(device[2].address), false);

    const to = privateKeyToAccount(generatePrivateKey()).address;
    assert.match((await tryCall(reader, s, propose(s, { kind: "send", to, cents: 5_00 })))!, /doesn't hold that much/);
    const wallet = createWalletClient({ account: owner, chain: foundry, transport });
    await reader.waitForTransactionReceipt({ hash: await wallet.writeContract({ address: cfg.usdc, abi: artifact("TestUSDC").abi, functionName: "mint", args: [safe, BigInt(10_000_000)] }) });
    await approve({ kind: "send", to, cents: 5_00 });
    assert.equal(await usdcCents(reader, cfg, to), 500);
  });

  it("says why before anyone signs", async () => {
    const s = await state();
    const { room } = await wrongResult();
    const why = (a: OwnerAction) => tryCall(reader, s, propose(s, a));
    assert.match((await why({ kind: "correct", roomId: room, outcome: "no" }))!, /already the room's result/);
    assert.match((await why({ kind: "release", roomId: room }))!, /isn't on hold/);
    assert.match((await why({ kind: "correct", roomId: crypto.randomUUID(), outcome: "no" }))!, /isn't on the contract/);
    await warp(31 * 60);
    assert.match((await why({ kind: "correct", roomId: room, outcome: "yes" }))!, /Too late/);
    assert.equal(describeCall(s, propose(s, { kind: "correct", roomId: room, outcome: "yes" }))?.roomId, room);
  });
});
