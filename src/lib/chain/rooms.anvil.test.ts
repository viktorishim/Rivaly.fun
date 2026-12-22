// Settling Elysium rooms against a local chain (anvil): real contracts, real
// stakes through the queue, the resolver posting results, the 30-minute
// window, and payouts checked cent for cent against planSettlement.
// Skipped unless ANVIL_URL is set (see queue.anvil.test.ts).

import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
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
import { chainRoomId, draftStake, encodeStakeCall, ROOM_EXPIRY_SECONDS, stakeMessages, usdcCents } from "./stakes.ts";
import { liveKey, MAX_RETRIES, payRoomOnChain, readRoom, watchUndecidedRoom } from "./rooms.ts";
import { planSettlement } from "../settlement/payouts.ts";

const URL = process.env.ANVIL_URL;
const root = new globalThis.URL("../../../", import.meta.url);
const artifact = (name: string) =>
  JSON.parse(readFileSync(new globalThis.URL(`contracts/out/${name}.sol/${name}.json`, root), "utf8")) as { abi: unknown[]; bytecode: { object: Hex } };

describe("settling rooms on a local chain", { skip: !URL && "ANVIL_URL not set" }, () => {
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
    for (const a of [owner, relayer, resolver, guardian]) await test.setBalance({ address: a.address, value: parseEther("10") });
    await test.setCode({ address: PERMIT2_ADDRESS, bytecode: readFileSync(new globalThis.URL("contracts/test/fixtures/permit2.runtime.hex", root), "utf8").trim() as Hex });
    const usdc = await deploy("TestUSDC", [owner.address]);
    const caps = { minStakeCents: BigInt(100), maxStakeCents: BigInt(100_000_000), maxPoolCents: BigInt(10_000_000_000), maxTotalHeldCents: (BigInt(1) << BigInt(64)) - BigInt(1) };
    const rooms = await deploy("RivalyRooms", [usdc, PERMIT2_ADDRESS, owner.address, relayer.address, resolver.address, guardian.address, owner.address, caps]);
    cfg = { chain: foundry, rpcUrl: URL!, usdc, rooms, transfers: owner.address };
    const signer = (a: PrivateKeyAccount) => createWalletClient({ account: a, chain: foundry, transport }) as unknown as Signer;
    deps = { store: new MemoryQueueStore(), reader, signers: { relayer: signer(relayer), resolver: signer(resolver), guardian: signer(guardian) }, chainId: foundry.id, maxPreflightAttempts: 1 };
  });

  it("pays winners exactly what planSettlement says, after the 30-minute window, once", async () => {
    const room = crypto.randomUUID();
    const lockAt = (await now()) + 3600;
    const [a, b, c, orphan] = [await newUser(), await newUser(), await newUser(), await newUser()];
    await stake(room, lockAt, a, "yes", 1_000);
    await stake(room, lockAt, b, "yes", 3_000);
    await stake(room, lockAt, c, "no", 2_500);
    await stake(room, lockAt, orphan, "no", 500); // a stake the database never recorded

    await warp(3700); // past kick-off
    const first = await payRoomOnChain(deps, cfg, room, "yes", await now());
    assert.equal(first.state, "waiting");
    assert.equal((first as { outcome: string }).outcome, "yes", "result posted");

    await warp(29 * 60);
    assert.equal((await payRoomOnChain(deps, cfg, room, "yes", await now())).state, "waiting", "window still open");

    await warp(2 * 60);
    const res = await payRoomOnChain(deps, cfg, room, "yes", await now());
    assert.equal(res.state, "paid");
    if (res.state !== "paid") return;

    const plan = planSettlement(
      [
        { id: "a", side: "yes", amountCents: 1_000 },
        { id: "b", side: "yes", amountCents: 3_000 },
        { id: "c", side: "no", amountCents: 2_500 },
        { id: "o", side: "no", amountCents: 500 },
      ],
      "yes",
      { rivalyBps: 300, hostBps: 200 },
    );
    const cents = (id: string) => plan.payouts.find((p) => p.entryId === id)!.cents;
    assert.equal(await usdcCents(reader, cfg, a.address), 10_000 - 1_000 + cents("a"));
    assert.equal(await usdcCents(reader, cfg, b.address), 10_000 - 3_000 + cents("b"));
    assert.equal(await usdcCents(reader, cfg, c.address), 7_500, "loser paid nothing");
    assert.equal(res.room.rivalyFeeCents, plan.rivalyCents);
    assert.equal(res.room.hostFeeCents, plan.hostCents);
    assert.equal(res.paid.size, 2);

    // A second run does nothing more.
    const again = await payRoomOnChain(deps, cfg, room, "yes", await now());
    assert.equal(again.state, "paid");
    assert.equal(again.state === "paid" && again.paid.size, 0);
    assert.equal(await usdcCents(reader, cfg, b.address), 10_000 - 3_000 + cents("b"));

    // The fees wait in the contract: the host claims theirs, Rivaly's goes to the treasury.
    const abi = artifact("RivalyRooms").abi;
    const view = (functionName: string, args: unknown[] = []) => reader.readContract({ address: cfg.rooms, abi, functionName, args }) as Promise<bigint>;
    assert.equal(Number(await view("hostBalanceCents", [host])), plan.hostCents);
    assert.equal(Number(await view("treasuryAccruedCents")), plan.rivalyCents);
    const hostRow = await settleJob(deps, {
      key: `host_claim:${room}`, role: "relayer", kind: "host_claim", to: cfg.rooms,
      data: encodeFunctionData({ abi, functionName: "claimHostFees", args: [host] }),
    });
    assert.equal(hostRow.status, "confirmed", hostRow.last_error ?? "");
    assert.equal(await usdcCents(reader, cfg, host), plan.hostCents, "host paid exactly their fee");
    const treasuryBefore = await usdcCents(reader, cfg, owner.address);
    const collect = await settleJob(deps, {
      key: `rivaly_collect:${room}`, role: "relayer", kind: "rivaly_collect", to: cfg.rooms,
      data: encodeFunctionData({ abi, functionName: "collectTreasury", args: [] }),
    });
    assert.equal(collect.status, "confirmed", collect.last_error ?? "");
    assert.equal((await usdcCents(reader, cfg, owner.address)) - treasuryBefore, plan.rivalyCents, "treasury got exactly Rivaly's fee");
    // Solvent: what the contract holds covers what it still owes.
    assert.ok((await usdcCents(reader, cfg, cfg.rooms)) >= Number(await view("liabilitiesCents")));
  });

  it("voids a room nobody resolved by its expiry, and refunds everyone straight away", async () => {
    const room = crypto.randomUUID();
    const lockAt = (await now()) + 3600;
    const [a, b] = [await newUser(), await newUser()];
    await stake(room, lockAt, a, "yes", 1_200);
    await stake(room, lockAt, b, "no", 800);
    await warp(3600 + ROOM_EXPIRY_SECONDS + 10);

    const res = await payRoomOnChain(deps, cfg, room, "yes", await now());
    assert.equal(res.state, "paid");
    assert.equal(res.state === "paid" && res.outcome, "void", "the chain's outcome wins");
    assert.equal(await usdcCents(reader, cfg, a.address), 10_000);
    assert.equal(await usdcCents(reader, cfg, b.address), 10_000);
  });

  it("a void result before kick-off refunds everyone, with no fee", async () => {
    const room = crypto.randomUUID();
    const lockAt = (await now()) + 3600;
    const [a, b] = [await newUser(), await newUser()];
    await stake(room, lockAt, a, "yes", 600);
    await stake(room, lockAt, b, "no", 900);

    assert.equal((await payRoomOnChain(deps, cfg, room, "void", await now())).state, "waiting");
    await warp(31 * 60);
    const res = await payRoomOnChain(deps, cfg, room, "void", await now());
    assert.equal(res.state, "paid");
    assert.equal(await usdcCents(reader, cfg, a.address), 10_000);
    assert.equal(await usdcCents(reader, cfg, b.address), 10_000);
    assert.equal((await readRoom(reader, cfg, room)).rivalyFeeCents, 0);
  });

  it("holds a result that isn't ours, and pays by the owner's correction", async () => {
    const room = crypto.randomUUID();
    const lockAt = (await now()) + 3600;
    const [a, b] = [await newUser(), await newUser()];
    await stake(room, lockAt, a, "yes", 1_000);
    await stake(room, lockAt, b, "no", 1_000);
    await warp(3700);
    const abi = artifact("RivalyRooms").abi;
    const id = chainRoomId(room);
    const isHeld = () => reader.readContract({ address: cfg.rooms, abi, functionName: "isHeld", args: [id] });

    // "no" lands on chain, but we decided "yes".
    assert.equal((await payRoomOnChain(deps, cfg, room, "no", await now())).state, "waiting");
    // Without the guardian key the server only raises the alarm.
    const noKey = { ...deps, signers: { ...deps.signers, guardian: undefined } };
    const alarm = await payRoomOnChain(noKey, cfg, room, "yes", await now());
    assert.equal(alarm.state === "waiting" && alarm.mismatch, true);
    assert.equal(await isHeld(), false);
    // With it, the room is held, once.
    for (let i = 0; i < 2; i++) {
      const res = await payRoomOnChain(deps, cfg, room, "yes", await now());
      assert.equal(res.state === "waiting" && res.mismatch, true);
      assert.equal(await isHeld(), true);
    }
    // Still nobody paid once the normal 30 minutes are over.
    await warp(31 * 60);
    assert.equal((await payRoomOnChain(deps, cfg, room, "yes", await now())).state, "waiting");
    assert.equal(await usdcCents(reader, cfg, b.address), 9_000);

    const wallet = createWalletClient({ account: owner, chain: foundry, transport });
    for (const [functionName, args] of [["correctResult", [id, 1]], ["releaseHold", [id]]] as const) {
      const hash = await wallet.writeContract({ address: cfg.rooms, abi, functionName, args });
      assert.equal((await reader.waitForTransactionReceipt({ hash })).status, "success", functionName);
    }
    const paid = await payRoomOnChain(deps, cfg, room, "yes", await now());
    assert.equal(paid.state === "paid" && paid.outcome, "yes");
    assert.ok((await usdcCents(reader, cfg, a.address)) > 10_000, "the right side won");
    assert.equal(await usdcCents(reader, cfg, b.address), 9_000);
  });

  it("holds a result posted before we decided anything", async () => {
    const room = crypto.randomUUID();
    const lockAt = (await now()) + 3600;
    const [a, b] = [await newUser(), await newUser()];
    await stake(room, lockAt, a, "yes", 1_000);
    await stake(room, lockAt, b, "no", 1_000);
    assert.equal(await watchUndecidedRoom(deps, cfg, room, await now()), null, "no result yet: nothing to report");

    // Mid-match, a result arrives that the server never sent (a misused key).
    await warp(3700);
    const abi = artifact("RivalyRooms").abi;
    const wallet = createWalletClient({ account: resolver, chain: foundry, transport });
    const hash = await wallet.writeContract({ address: cfg.rooms, abi, functionName: "resolve", args: [chainRoomId(room), 2] });
    assert.equal((await reader.waitForTransactionReceipt({ hash })).status, "success");

    const seen = await watchUndecidedRoom(deps, cfg, room, await now());
    assert.equal(seen?.outcome, "no");
    assert.equal(seen?.held, true, "held with the guardian key");
    const isHeld = await reader.readContract({ address: cfg.rooms, abi, functionName: "isHeld", args: [chainRoomId(room)] });
    assert.equal(isHeld, true);
    await warp(31 * 60);
    assert.equal(await usdcCents(reader, cfg, a.address), 9_000, "nobody paid while it's held");
  });

  it("closes stakes first when the match kicked off before the room's cut-off", async () => {
    const room = crypto.randomUUID();
    const lockAt = (await now()) + 3600;
    const [a, b] = [await newUser(), await newUser()];
    await stake(room, lockAt, a, "yes", 1_000);
    await stake(room, lockAt, b, "no", 1_000);

    // Decided before the chain's cut-off with no sign the kick-off moved
    // (a feed calling the match too early): nothing is posted.
    const early = await payRoomOnChain(deps, cfg, room, "yes", await now());
    assert.equal(early.state === "waiting" && early.outcome, null, "waits when the kick-off hasn't moved");
    assert.equal((await readRoom(reader, cfg, room)).lockAt, lockAt, "stakes still open");

    // The match really kicked off 20 minutes ago, before the room's cut-off.
    const kickedOff = (await now()) - 20 * 60;
    const noKey = { ...deps, signers: { ...deps.signers, guardian: undefined } };
    const stuck = await payRoomOnChain(noKey, cfg, room, "yes", await now(), undefined, kickedOff);
    assert.equal(stuck.state === "waiting" && stuck.outcome, null, "without the guardian key it waits");
    const tooSoon = await payRoomOnChain(deps, cfg, room, "yes", await now(), undefined, (await now()) - 60);
    assert.equal(tooSoon.state === "waiting" && tooSoon.outcome, null, "not in the first 15 minutes of the match");
    const res = await payRoomOnChain(deps, cfg, room, "yes", await now(), undefined, kickedOff);
    assert.equal(res.state === "waiting" && res.outcome, "yes", (res as { detail?: string }).detail);
    assert.ok((await readRoom(reader, cfg, room)).lockAt < lockAt, "stakes closed");
    await warp(31 * 60);
    assert.equal((await payRoomOnChain(deps, cfg, room, "yes", await now())).state, "paid");
  });

  it("keeps a room retrying after many refusals, at a slower pace", async () => {
    const base = `resolve:${crypto.randomUUID()}`;
    // Every key up to the limit was refused by the chain.
    const refused = { status: "reverted" };
    const d = { ...deps, store: { ...deps.store, byKey: async () => refused } } as unknown as QueueDeps;
    const t = 1_800_000_000_000;
    const later = await liveKey(d, base, t);
    assert.ok(later.startsWith(`${base}@`), later);
    assert.equal(await liveKey(d, base, t + 60_000), later, "same key within ten minutes");
    assert.notEqual(await liveKey(d, base, t + 600_000), later, "a fresh key ten minutes on");
  });

  it("doesn't hold a room the owner corrected", async () => {
    const room = crypto.randomUUID();
    const lockAt = (await now()) + 3600;
    const [a, b] = [await newUser(), await newUser()];
    await stake(room, lockAt, a, "yes", 1_000);
    await stake(room, lockAt, b, "no", 1_000);
    await warp(3700);
    await payRoomOnChain(deps, cfg, room, "yes", await now());
    const abi = artifact("RivalyRooms").abi;
    const wallet = createWalletClient({ account: owner, chain: foundry, transport });
    const hash = await wallet.writeContract({ address: cfg.rooms, abi, functionName: "correctResult", args: [chainRoomId(room), 2] });
    await reader.waitForTransactionReceipt({ hash });
    const res = await payRoomOnChain(deps, cfg, room, "yes", await now());
    assert.equal(res.state === "waiting" && !res.mismatch, true);
    await warp(31 * 60);
    const paid = await payRoomOnChain(deps, cfg, room, "yes", await now());
    assert.equal(paid.state === "paid" && paid.outcome, "no", "the owner's correction is what's paid");
  });

  it("says so when there's no room on chain", async () => {
    assert.equal((await payRoomOnChain(deps, cfg, crypto.randomUUID(), "yes", await now())).state, "no_room");
  });
});
