// Settling an Elysium room on chain: post the result, wait out the correction
// window, then pay every position the contract holds. No database here — the
// settlement engine (settlement/settle-elysium.ts) mirrors what this returns —
// so it's tested end to end on a local chain.
//
//   result   resolve(yes|no|void) by the resolver, once; or voidExpired by the
//            relayer if the room passed its expiry with no result
//   window   payable when the contract says (payableAt): 30 minutes after the
//            result, or later if the guardian put the room on hold
//   pay      settle in steps, then claimMany over EVERY staker on chain, so a
//            stake the database never recorded (an orphan) is paid too
//
// Every send goes through the queue with a fixed key, so a re-run or a racing
// run never sends twice: the contract pays each position at most once anyway.
// A job the chain refused (reverted, or cancelled after failing its checks)
// is tried again under the next key (liveKey), so a pause or a hold that has
// since ended never leaves a room stuck.

import { encodeFunctionData, keccak256, toHex, type Address, type Hex, type PublicClient } from "viem";
import { rivalyRoomsAbi } from "./abi.ts";
import type { ChainConfig } from "./config.ts";
import { settleJob, type QueueDeps, type TxRow } from "./queue.ts";
import { readHeld, readResultsPaused } from "./reads.ts";
import { chainRoomId } from "./stakes.ts";

export type ChainOutcome = "yes" | "no" | "void";
const OUTCOMES = [null, "yes", "no", "void"] as const;
const OUTCOME_CODE: Record<ChainOutcome, number> = { yes: 1, no: 2, void: 3 };

/** Positions per settle step and per claimMany: well inside a block's gas. */
export const SETTLE_STEPS = BigInt(300);
export const CLAIMS_PER_TX = 60;

export interface ChainRoom {
  exists: boolean;
  outcome: ChainOutcome | null;
  /** The owner has corrected the result (allowed once). */
  corrected: boolean;
  settled: boolean;
  expiryVoid: boolean;
  lockAt: number;
  expiresAt: number;
  resolvedAt: number;
  yesCents: number;
  noCents: number;
  stakerSlots: number;
  settleCursor: number;
  rivalyFeeCents: number;
  hostFeeCents: number;
  rivalyBps: number;
  hostBps: number;
}

export async function readRoom(reader: PublicClient, cfg: ChainConfig, roomUuid: string): Promise<ChainRoom> {
  const v = await reader.readContract({ address: cfg.rooms, abi: rivalyRoomsAbi, functionName: "room", args: [chainRoomId(roomUuid)] });
  return {
    exists: v.lockAt !== 0,
    outcome: OUTCOMES[v.outcome] ?? null,
    corrected: v.corrected,
    settled: v.settled,
    expiryVoid: v.expiryVoid,
    lockAt: Number(v.lockAt),
    expiresAt: Number(v.expiresAt),
    resolvedAt: Number(v.resolvedAt),
    yesCents: Number(v.yesCents),
    noCents: Number(v.noCents),
    stakerSlots: Number(v.stakerSlots),
    settleCursor: Number(v.settleCursor),
    rivalyFeeCents: Number(v.rivalyFeeCents),
    hostFeeCents: Number(v.hostFeeCents),
    rivalyBps: Number(v.rivalyBps),
    hostBps: Number(v.hostBps),
  };
}

/** Every address that ever staked in the room, in staking order (repeats removed). */
export async function allStakers(reader: PublicClient, cfg: ChainConfig, roomUuid: string, slots: number): Promise<Address[]> {
  const id = chainRoomId(roomUuid);
  const out: Address[] = [];
  for (let from = 0; from < slots; from += 200) {
    const page = await reader.readContract({
      address: cfg.rooms,
      abi: rivalyRoomsAbi,
      functionName: "stakers",
      args: [id, BigInt(from), BigInt(200)],
    });
    out.push(...page);
  }
  return [...new Set(out)];
}

async function owedTo(reader: PublicClient, cfg: ChainConfig, roomUuid: string, who: Address[]): Promise<Map<Address, number>> {
  const id = chainRoomId(roomUuid);
  const owed = await Promise.all(
    who.map((w) => reader.readContract({ address: cfg.rooms, abi: rivalyRoomsAbi, functionName: "owed", args: [id, w] })),
  );
  return new Map(who.map((w, i) => [w, Number(owed[i])]));
}

export type PayState =
  | { state: "no_room" } // nothing on chain (no stake ever landed)
  | { state: "waiting"; outcome: ChainOutcome | null; payableAt: number | null; detail?: string; mismatch?: boolean; yesCents?: number; noCents?: number }
  | { state: "paid"; outcome: ChainOutcome; room: ChainRoom; paid: Map<Address, { cents: number; tx: Hex }> };

const done = (row: TxRow) => row.status === "confirmed";
const failed = (row: TxRow) => row.status === "reverted" || row.status === "cancelled";

/** How long a match must have been under way, from its moved kick-off, before stakes close early on chain. */
export const EARLY_CLOSE_AFTER_KICKOFF = 15 * 60;

/** Retries per step before a room is left for a person (Admin health shows it). */
export const MAX_RETRIES = 20;

/**
 * The key to use for a job: `base` until the chain refuses it, then `base#2`,
 * `base#3`… A refused job is final in the queue, so retrying needs a new key.
 * After MAX_RETRIES refusals it gets one fresh try every ten minutes, so a long
 * outage (no gas, the node down) slows a room down but never strands it.
 */
export async function liveKey(deps: QueueDeps, base: string, nowMs = Date.now()): Promise<string> {
  for (let n = 1; n <= MAX_RETRIES; n++) {
    const key = n === 1 ? base : `${base}#${n}`;
    const row = await deps.store.byKey(key);
    if (!row || !failed(row)) return key;
  }
  return `${base}@${Math.floor(nowMs / 600_000)}`;
}

export interface UnexpectedResult {
  outcome: ChainOutcome;
  /** Held now (or already), so the owner has 24 hours to correct it. */
  held: boolean;
  /** Still inside the first 30 minutes, when a hold is allowed. */
  holdable: boolean;
  yesCents: number;
  noCents: number;
}

/**
 * A room the database hasn't decided yet should have no result on chain: the
 * server posts one only after deciding. Any result found here came from
 * somewhere else, so it's held with the guardian key while a hold is still
 * allowed, and returned so the caller raises the alarm. Null when the chain
 * shows nothing unexpected.
 */
export async function watchUndecidedRoom(deps: QueueDeps, cfg: ChainConfig, roomUuid: string, nowSeconds: number, jobTimeoutMs = 8_000): Promise<UnexpectedResult | null> {
  const room = await readRoom(deps.reader, cfg, roomUuid);
  if (!room.exists || room.outcome === null || room.expiryVoid || room.corrected) return null;
  const id = chainRoomId(roomUuid);
  const holdable = !room.settled && nowSeconds < room.resolvedAt + 30 * 60;
  let held = await readHeld(deps.reader, cfg.rooms, id);
  if (holdable && !held && deps.signers.guardian) {
    const row = await settleJob(
      deps,
      {
        key: await liveKey(deps, `hold:${roomUuid}`),
        role: "guardian",
        kind: "hold_result",
        to: cfg.rooms,
        data: encodeFunctionData({ abi: rivalyRoomsAbi, functionName: "holdResult", args: [id] }),
        ref: { room: roomUuid, chain: room.outcome, ours: null },
      },
      jobTimeoutMs,
    );
    held = done(row);
  }
  return { outcome: room.outcome, held, holdable, yesCents: room.yesCents, noCents: room.noCents };
}

/**
 * One pass at settling a room on chain. Safe to call every minute until it
 * says "paid": each step is skipped once the chain shows it happened.
 * `decided` is the database's result; the chain's own outcome wins if they
 * differ (a room voided at expiry, or the owner's correction).
 */
export async function payRoomOnChain(
  deps: QueueDeps,
  cfg: ChainConfig,
  roomUuid: string,
  decided: ChainOutcome,
  nowSeconds: number,
  jobTimeoutMs = 8_000,
  /**
   * When the match really kicked off, in seconds, if it's earlier than the
   * room's cut-off on chain and the match is under way. Only then may stakes
   * close early so a result can be posted; any other result decided before
   * the cut-off waits (a feed calling a match too early can't post one).
   */
  movedKickoff: number | null = null,
): Promise<PayState> {
  const reader = deps.reader;
  const id = chainRoomId(roomUuid);
  let room = await readRoom(reader, cfg, roomUuid);
  if (!room.exists) return { state: "no_room" };

  // 1. The result, once.
  if (room.outcome === null) {
    const expired = nowSeconds >= room.expiresAt;
    if (!expired && (await readResultsPaused(reader, cfg.rooms))) {
      return { state: "waiting", outcome: null, payableAt: null, detail: "results paused" };
    }
    // Decided before the chain's stake cut-off: the match kicked off earlier
    // than the room was opened for. Close stakes first (the guardian's job),
    // or the contract refuses a YES/NO this early.
    if (!expired && decided !== "void" && nowSeconds < room.lockAt) {
      const moved = movedKickoff !== null && movedKickoff < room.lockAt && nowSeconds >= movedKickoff + EARLY_CLOSE_AFTER_KICKOFF;
      if (!moved) return { state: "waiting", outcome: null, payableAt: null, detail: "decided before the room's kick-off on chain, and the kick-off hasn't moved" };
      if (!deps.signers.guardian) return { state: "waiting", outcome: null, payableAt: null, detail: "stakes still open on chain, no guardian key to close them" };
      const close = await settleJob(
        deps,
        {
          key: await liveKey(deps, `close:${roomUuid}`),
          role: "guardian",
          kind: "close_stakes",
          to: cfg.rooms,
          data: encodeFunctionData({ abi: rivalyRoomsAbi, functionName: "closeStakes", args: [id] }),
          ref: { room: roomUuid },
        },
        jobTimeoutMs,
      );
      const before = room.lockAt;
      room = await readRoom(reader, cfg, roomUuid);
      if (room.lockAt >= before && !done(close)) return { state: "waiting", outcome: null, payableAt: null, detail: `closing stakes: ${close.status}` };
    }
    const job =
      expired
        ? {
            key: await liveKey(deps, `void_expired:${roomUuid}`),
            role: "relayer" as const,
            kind: "void_expired",
            data: encodeFunctionData({ abi: rivalyRoomsAbi, functionName: "voidExpired", args: [id] }),
          }
        : {
            key: await liveKey(deps, `resolve:${roomUuid}`),
            role: "resolver" as const,
            kind: "resolve",
            data: encodeFunctionData({ abi: rivalyRoomsAbi, functionName: "resolve", args: [id, OUTCOME_CODE[decided]] }),
          };
    const row = await settleJob(deps, { ...job, to: cfg.rooms, ref: { room: roomUuid } }, jobTimeoutMs);
    if (!done(row)) return { state: "waiting", outcome: null, payableAt: null, detail: `${job.kind} ${row.status}` };
    room = await readRoom(reader, cfg, roomUuid);
    if (room.outcome === null) return { state: "waiting", outcome: null, payableAt: null, detail: "result not visible yet" };
  }
  const outcome = room.outcome;

  // The watch: a result on chain that isn't the one we decided is held for 24
  // hours with the guardian key, if the server has it, so the owner can check
  // it. Not after an expiry void (the contract decided that), not once the
  // owner has corrected it (theirs is the last word), and only inside the first 30 minutes, when a hold
  // is allowed. The caller raises the alarm from `mismatch`.
  if (outcome !== decided && !room.corrected && !room.expiryVoid && !room.settled && nowSeconds < room.resolvedAt + 30 * 60) {
    const held = await readHeld(reader, cfg.rooms, id);
    if (!held && deps.signers.guardian) {
      await settleJob(
        deps,
        {
          key: await liveKey(deps, `hold:${roomUuid}`),
          role: "guardian",
          kind: "hold_result",
          to: cfg.rooms,
          data: encodeFunctionData({ abi: rivalyRoomsAbi, functionName: "holdResult", args: [id] }),
          ref: { room: roomUuid, chain: outcome, ours: decided },
        },
        jobTimeoutMs,
      );
    }
    return { state: "waiting", outcome, payableAt: null, detail: `mismatch: chain ${outcome}, ours ${decided}${held ? ", held" : deps.signers.guardian ? ", holding" : ", no guardian key"}`, mismatch: true, yesCents: room.yesCents, noCents: room.noCents };
  }

  // 2. The correction window (none after an expiry void), as the contract
  //    counts it: a held room pays later than 30 minutes.
  const payableAt = Number(await reader.readContract({ address: cfg.rooms, abi: rivalyRoomsAbi, functionName: "payableAt", args: [id] }));
  if (!room.settled && nowSeconds < payableAt) return { state: "waiting", outcome, payableAt, detail: "correction window", yesCents: room.yesCents, noCents: room.noCents };

  // 3. Settle in steps (large rooms), then pay everyone the chain still owes.
  for (let step = 0; !room.settled && step < 20; step++) {
    const row = await settleJob(
      deps,
      {
        // Keyed by where settling has got to on chain, never by this loop's count.
        key: await liveKey(deps, `settle:${roomUuid}:${room.settleCursor}`),
        role: "relayer",
        kind: "settle",
        to: cfg.rooms,
        data: encodeFunctionData({ abi: rivalyRoomsAbi, functionName: "settle", args: [id, SETTLE_STEPS] }),
        ref: { room: roomUuid },
      },
      jobTimeoutMs,
    );
    room = await readRoom(reader, cfg, roomUuid);
    // A reverted step is fine if another run settled the room meanwhile.
    if (!room.settled && !done(row)) return { state: "waiting", outcome, payableAt, detail: `settle ${row.status}` };
  }
  if (!room.settled) return { state: "waiting", outcome, payableAt, detail: "settling" };

  const stakers = await allStakers(reader, cfg, roomUuid, room.stakerSlots);
  const before = await owedTo(reader, cfg, roomUuid, stakers);
  const toPay = stakers.filter((s) => (before.get(s) ?? 0) > 0);
  const paid = new Map<Address, { cents: number; tx: Hex }>();
  for (let i = 0; i < toPay.length; i += CLAIMS_PER_TX) {
    const chunk = toPay.slice(i, i + CLAIMS_PER_TX);
    // The key names who's in the batch, so a later run with fewer left to pay
    // makes a new job instead of finding an old one.
    const row = await settleJob(
      deps,
      {
        key: `claim:${roomUuid}:${keccak256(toHex(chunk.join(","))).slice(2, 18)}`,
        role: "relayer",
        kind: "claim_many",
        to: cfg.rooms,
        data: encodeFunctionData({ abi: rivalyRoomsAbi, functionName: "claimMany", args: [id, chunk] }),
        ref: { room: roomUuid, count: chunk.length },
      },
      jobTimeoutMs,
    );
    if (done(row) && row.tx_hash) {
      for (const a of chunk) paid.set(a, { cents: before.get(a) ?? 0, tx: row.tx_hash as Hex });
      continue;
    }
    if (row.status !== "reverted" && row.status !== "cancelled") continue; // still landing: next run
    // The batch failed: one at a time, so one payout that can't land doesn't hold up the rest.
    for (const a of chunk) {
      const one = await settleJob(
        deps,
        {
          key: await liveKey(deps, `claim1:${roomUuid}:${a.toLowerCase()}`),
          role: "relayer",
          kind: "claim",
          to: cfg.rooms,
          data: encodeFunctionData({ abi: rivalyRoomsAbi, functionName: "claim", args: [id, a] }),
          ref: { room: roomUuid, staker: a },
        },
        jobTimeoutMs,
      );
      if (done(one) && one.tx_hash) paid.set(a, { cents: before.get(a) ?? 0, tx: one.tx_hash as Hex });
    }
  }

  // Everyone paid? (Losers are owed 0 and stay as they are.)
  const after = await owedTo(reader, cfg, roomUuid, stakers);
  const unpaid = stakers.filter((s) => (after.get(s) ?? 0) > 0);
  if (unpaid.length > 0) return { state: "waiting", outcome, payableAt, detail: `${unpaid.length} payout(s) still landing` };
  return { state: "paid", outcome, room, paid };
}
