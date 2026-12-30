// Server-only. The Elysium half of the stake actions (app/rooms/actions.ts):
// what a room's on-chain terms are, the draft the user signs, sending it
// through the queue, and writing the room / entry only once the contract
// holds the stake. Also used by settlement's stake recovery.
//
//   prepare  draftStake() fixes every value; the draft is stored with the intent
//   submit   both signatures checked → relayer sends via the queue →
//            position read back → create_room_with_stake / join_room_with_stake
//   failure  the entry can't be written: refundStake before kick-off (queued,
//            so it's delivered even if this request dies); after kick-off the
//            stake plays and settlement pays it like any other position.

import type { StepTimer } from "@/lib/server-timing";
import type { Address, Hex } from "viem";
import { getAddress, isAddress } from "viem";
import type { createAdminClient } from "@/lib/supabase/admin";
import { chainConfig, type ChainConfig } from "./config.ts";
import { processQueue, settleJob, type QueueDeps, type QueueStore, type Signer, type TxRow } from "./queue.ts";
import { SupabaseQueueStore } from "./queue-store.ts";
import { payRoomOnChain } from "./rooms.ts";
import { ChainError, chainReader, roleConfigured, signerFor, verifyUserSignature } from "./server.ts";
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
  type StakeDraft,
  type StakeSignatures,
} from "./stakes.ts";

if (typeof window !== "undefined") {
  throw new Error("src/lib/chain/stake-flow.ts must never be bundled for the browser.");
}

type Admin = ReturnType<typeof createAdminClient>;

/** Elysium can take stakes: chain settings and the relayer key are both set. */
export function elysiumReady(): boolean {
  return chainConfig() !== null && roleConfigured("relayer");
}

function cfg(): ChainConfig {
  const c = chainConfig();
  if (!c) throw new ChainError("Elysium isn't configured.");
  return c;
}

let testStore: QueueStore | null = null;

/** Tests only: the queue keeps its rows here instead of chain_txs. Refused in production builds. */
export function setQueueStoreForTests(store: QueueStore | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("setQueueStoreForTests is for tests only.");
  testStore = store;
}

export function queueDeps(admin: Admin): QueueDeps {
  return {
    store: testStore ?? new SupabaseQueueStore(admin),
    reader: chainReader(),
    signers: {
      relayer: signerFor("relayer") as unknown as Signer,
      // Results are posted only by the resolver key; settlement needs it, stakes don't.
      ...(roleConfigured("resolver") ? { resolver: signerFor("resolver") as unknown as Signer } : {}),
      // Sign-up grants on Elysium (grants/signup-elysium.ts).
      ...(roleConfigured("welcome") ? { welcome: signerFor("welcome") as unknown as Signer } : {}),
      // Holding a room whose result on chain isn't ours (rooms.ts): optional.
      ...(roleConfigured("guardian") ? { guardian: signerFor("guardian") as unknown as Signer } : {}),
    },
    chainId: cfg().chain.id,
  };
}

export function evmAddress(raw: unknown): Address | null {
  return typeof raw === "string" && isAddress(raw) ? getAddress(raw) : null;
}

// ── Intents ───────────────────────────────────────────────────────────────

interface IntentLike {
  id: string;
  kind: string;
  room_id: string | null;
  payload: unknown;
  wallet_address: string;
  amount_cents: number;
  side?: string;
  message_base64?: string;
}

/** The room id if this stake intent is for an Elysium room, else null. */
export function elysiumRoomOf(intent: Pick<IntentLike, "kind" | "room_id" | "payload">): string | null {
  const p = (intent.payload ?? {}) as Record<string, unknown>;
  if (intent.kind === "create") return p.p_custody === "elysium" && typeof p.p_room_id === "string" ? p.p_room_id : null;
  return p.custody === "elysium" ? (intent.room_id ?? (typeof p.p_room === "string" ? p.p_room : null)) : null;
}

const stakeKey = (intentId: string) => `stake:${intentId}`;
const refundKey = (intentId: string) => `stake_refund:${intentId}`;

// Stakes close when they do on Solana (actions.ts, a minute before kick-off;
// the contract refuses any after its lock). A stake that lands and then can't
// be recorded is refunded until 30s before lock; after that a join is paid by
// settlement and a new room's stake is returned by returnUnrecordedRooms.
const REFUND_CUTOFF_SECONDS = 30;

// ── Terms ─────────────────────────────────────────────────────────────────

/** A new room's terms: fixed now, and signed identically by every stake in it. */
export function newRoomTerms(host: Address, kickoffAt: string, feeBps: number, hostFeeBps: number, side: "yes" | "no", amountCents: number): RoomTerms {
  const lockAt = Math.floor(+new Date(kickoffAt) / 1000);
  return {
    roomUuid: crypto.randomUUID(),
    side,
    amountCents,
    host,
    rivalyBps: feeBps,
    hostBps: hostFeeBps,
    lockAt,
    expiresAt: lockAt + ROOM_EXPIRY_SECONDS,
  };
}

/** create_room_with_stake's Elysium arguments for these terms. */
export function createPayload(t: RoomTerms): Record<string, unknown> {
  return {
    p_room_id: t.roomUuid,
    p_custody: "elysium",
    p_fee_bps: t.rivalyBps,
    p_host_fee_bps: t.hostBps,
    p_chain_host: t.host,
    p_chain_lock_at: new Date(t.lockAt * 1000).toISOString(),
    p_chain_expires_at: new Date(t.expiresAt * 1000).toISOString(),
  };
}

/** An existing room's terms, as stored when it was created (the first stake signed these). */
export function joinTerms(
  room: { id: string; chain_host: string | null; chain_lock_at: string | null; chain_expires_at: string | null; fee_bps: number; host_fee_bps: number },
  side: "yes" | "no",
  amountCents: number,
): RoomTerms | null {
  const host = evmAddress(room.chain_host);
  if (!host || !room.chain_lock_at || !room.chain_expires_at) return null;
  return {
    roomUuid: room.id,
    side,
    amountCents,
    host,
    rivalyBps: Number(room.fee_bps),
    hostBps: Number(room.host_fee_bps),
    lockAt: Math.floor(+new Date(room.chain_lock_at) / 1000),
    expiresAt: Math.floor(+new Date(room.chain_expires_at) / 1000),
  };
}

export async function walletCents(wallet: Address): Promise<number> {
  return usdcCents(chainReader(), cfg(), wallet);
}

// ── Prepare ───────────────────────────────────────────────────────────────

/** What the intent stores and what the browser gets to sign. */
export async function prepareElysium(wallet: Address, terms: RoomTerms) {
  const draft = await draftStake(chainReader(), cfg(), wallet, terms);
  const json = draftToJson(draft);
  return {
    draftJson: json,
    messageBase64: Buffer.from(JSON.stringify(json)).toString("base64"),
    deadline: Number(draft.transfer.deadline),
  };
}

function draftOf(intent: IntentLike): StakeDraft {
  return draftFromJson(JSON.parse(Buffer.from(intent.message_base64 ?? "", "base64").toString("utf8")));
}

// ── Submit ────────────────────────────────────────────────────────────────

/** The exact call the relayer is about to send. */
export interface StakeCall {
  to: Address;
  data: Hex;
}

export type ElysiumSubmit =
  | { ok: true; roomId: string; inviteCode: string | null; txHash: Hex }
  | { ok: false; error: string; pending?: boolean };

const DB_ERRORS: Record<string, string> = {
  stake_out_of_range: "That stake is outside this room's limits.",
  room_not_found: "Room not found.",
  room_closed: "This room isn't open for entries anymore.",
  already_joined: "You're already in this room.",
  stakes_closed: "Stakes are closed — this match has kicked off.",
  match_not_found: "That match isn't open for rooms.",
};

/**
 * Checks the user's signatures against the stored draft, sends the stake
 * through the queue and, once it's on chain, writes the room / entry.
 * The intent must already be claimed ('submitted') by the caller.
 * `beforeSend` runs once everything has been checked, right before the stake is
 * sent (a free stake is paid in here), and is given that stake to test-run; if
 * it says no, nothing is sent.
 */
export async function submitElysium(
  admin: Admin,
  userId: string,
  intent: IntentLike,
  sigs: StakeSignatures,
  timer?: StepTimer,
  beforeSend?: (stake: StakeCall) => Promise<{ ok: true } | { ok: false; error: string; pending?: boolean }>,
): Promise<ElysiumSubmit> {
  const roomId = elysiumRoomOf(intent);
  if (!roomId) return { ok: false, error: "Couldn't send the stake — try again." };
  let draft: StakeDraft;
  try {
    draft = draftOf(intent);
  } catch {
    return fail(admin, intent.id, "Couldn't send the stake — try again.");
  }
  const c = cfg();
  if (
    draft.chainId !== c.chain.id ||
    draft.rooms !== c.rooms ||
    draft.staker !== evmAddress(intent.wallet_address) ||
    Number(draft.terms.amountCents) !== Number(intent.amount_cents)
  ) {
    return fail(admin, intent.id, "Couldn't send the stake — try again.");
  }
  if (Number(draft.transfer.deadline) <= Date.now() / 1000) return fail(admin, intent.id, "That stake expired — tap again to retry.");

  const msgs = stakeMessages(draft);
  const sigOk =
    (await verifyUserSignature(msgs.stake, draft.staker, sigs.stake)) &&
    (!msgs.usdcPermit || (!!sigs.usdcPermit && (await verifyUserSignature(msgs.usdcPermit, draft.staker, sigs.usdcPermit))));
  timer?.mark("verify");
  if (!sigOk) return fail(admin, intent.id, "Your wallet's signature didn't match — try again.");

  let data: Hex;
  try {
    data = encodeStakeCall(draft, sigs);
  } catch (e) {
    return fail(admin, intent.id, e instanceof StakeError ? e.message : "Couldn't send the stake — try again.");
  }

  if (beforeSend) {
    const ready = await beforeSend({ to: c.rooms, data });
    timer?.mark("gift");
    if (!ready.ok) return ready.pending ? { ok: false, pending: true, error: ready.error } : fail(admin, intent.id, ready.error);
  }

  const deps = queueDeps(admin);
  const row = await settleJob(deps, {
    key: stakeKey(intent.id),
    role: "relayer",
    kind: "stake",
    to: c.rooms,
    data,
    roomId: intent.kind === "join" ? roomId : undefined,
    userId,
    ref: { intent: intent.id, room: roomId },
  }, undefined, STAKE_POLL_MS, timer);
  return afterStakeTx(admin, userId, intent, draft, row, timer);
}

// Someone is watching a spinner while a stake confirms, so the queue looks
// for the receipt every 200 ms instead of the default 500. Reads only; the
// overall wait (20 s) and everything the queue decides are unchanged.
const STAKE_POLL_MS = 200;

/** Decides from the stake's queue row: finish, wait, or fail. Shared with recovery. */
async function afterStakeTx(admin: Admin, userId: string, intent: IntentLike, draft: StakeDraft, row: TxRow, timer?: StepTimer): Promise<ElysiumSubmit> {
  if (row.status === "cancelled" || row.status === "reverted") {
    // Never sent, or sent and refused: no money moved.
    return fail(admin, intent.id, "Couldn't place the stake — nothing was taken. Try again.");
  }
  if (row.status !== "confirmed" || !row.tx_hash) {
    return { ok: false, pending: true, error: "Your stake is still confirming — it'll show up in a moment." };
  }
  const txHash = row.tx_hash as Hex;
  // The contract is the truth: the position must be there, on the right side, for the right amount.
  const roomId = elysiumRoomOf(intent)!;
  const side = draft.terms.side === 1 ? "yes" : "no";
  // Saving the hash on the intent and reading the position don't depend on
  // each other, so they run together; both always finish before going on.
  const [, posRead] = await Promise.allSettled([
    admin.from("stake_intents").update({ tx_signature: txHash }).eq("id", intent.id),
    readPosition(chainReader(), cfg(), roomId, draft.staker),
  ]);
  timer?.mark("position");
  if (posRead.status === "rejected") throw posRead.reason;
  const pos = posRead.value;
  if (pos.status !== "active" || pos.side !== side || pos.amountCents !== Number(draft.terms.amountCents)) {
    return { ok: false, pending: true, error: "Your stake is still confirming — it'll show up in a moment." };
  }

  const payload = intent.payload as Record<string, unknown>;
  const write =
    intent.kind === "create"
      ? await admin
          .rpc("create_room_with_stake", { p_user: userId, ...payload, p_side: side, p_stake: intent.amount_cents, p_stake_tx: txHash })
          .single<{ room_id: string; invite_code: string }>()
      : await admin.rpc("join_room_with_stake", { p_user: userId, p_room: roomId, p_side: side, p_amount: intent.amount_cents, p_stake_tx: txHash });
  timer?.mark("record");

  if (write.error) {
    // Already written by an earlier attempt (this is a retry or recovery)?
    const { data: entry } = await admin.from("entries").select("room_id").eq("stake_tx_signature", txHash).maybeSingle();
    if (entry) {
      await admin.from("stake_intents").update({ status: "completed", room_id: entry.room_id }).eq("id", intent.id);
      const { data: room } = await admin.from("rooms").select("invite_code").eq("id", entry.room_id).maybeSingle();
      return { ok: true, roomId: entry.room_id as string, inviteCode: (room?.invite_code as string | null) ?? null, txHash };
    }
    const reason = DB_ERRORS[write.error.message] ?? "Couldn't record the stake.";
    const refunded = await refundElysium(admin, intent, draft);
    return {
      ok: false,
      error: refunded
        ? `${reason} Your $${(intent.amount_cents / 100).toFixed(2)} is on its way back to your wallet.`
        : intent.kind === "create"
          ? `${reason} Your $${(intent.amount_cents / 100).toFixed(2)} will be returned to your wallet automatically within the hour.`
          : `${reason} Kick-off has passed, so your stake stays in the match and is paid out with it.`,
    };
  }

  const created = intent.kind === "create" ? (write.data as { room_id: string; invite_code: string }) : null;
  const finalRoom = created?.room_id ?? roomId;
  await admin.from("stake_intents").update({ status: "completed", room_id: finalRoom }).eq("id", intent.id);
  timer?.mark("finish");
  return { ok: true, roomId: finalRoom, inviteCode: created?.invite_code ?? null, txHash };
}

/**
 * Queues the stake's refund. The contract allows it only before kick-off
 * (lockAt); after that the stake plays and settlement pays it. Returns false
 * when it's too late to refund. The queue delivers it even if this request dies.
 */
async function refundElysium(admin: Admin, intent: IntentLike, draft: StakeDraft): Promise<boolean> {
  if (Date.now() / 1000 >= draft.terms.lockAt - REFUND_CUTOFF_SECONDS) {
    await admin.from("stake_intents").update({ status: "failed", error: "paid_by_settlement" }).eq("id", intent.id);
    return false;
  }
  const roomId = elysiumRoomOf(intent)!;
  const deps = queueDeps(admin);
  const row = await settleJob(deps, {
    key: refundKey(intent.id),
    role: "relayer",
    kind: "stake_refund",
    to: cfg().rooms,
    data: encodeRefundCall(roomId, draft.staker),
    ref: { intent: intent.id, room: roomId },
  });
  await admin
    .from("stake_intents")
    .update({ status: "failed", error: row.status === "confirmed" ? `refunded:${row.tx_hash}` : `refund_queued:${refundKey(intent.id)}` })
    .eq("id", intent.id);
  return true;
}

async function fail(admin: Admin, intentId: string, error: string): Promise<ElysiumSubmit> {
  await admin.from("stake_intents").update({ status: "failed", error }).eq("id", intentId);
  return { ok: false, error };
}

// ── Recovery (settlement cron) ────────────────────────────────────────────

/**
 * Elysium stakes left 'submitted' (a request died, or the chain was slow):
 * works the queue, then finishes each from its queue row — writes the entry,
 * refunds it, or marks it failed. Never touches Solana intents.
 */
export async function recoverElysiumStakes(admin: Admin): Promise<number> {
  if (!elysiumReady()) return 0;
  const deps = queueDeps(admin);
  await processQueue(deps);

  // Same wait as the Solana pass: a live submit is long finished by then.
  const cutoff = new Date(Date.now() - 3 * 60_000).toISOString();
  const { data } = await admin
    .from("stake_intents")
    .select("id, user_id, kind, room_id, payload, wallet_address, amount_cents, side, message_base64")
    .eq("status", "submitted")
    .lt("created_at", cutoff)
    .limit(50);
  let handled = 0;
  for (const intent of (data ?? []) as (IntentLike & { user_id: string })[]) {
    if (!elysiumRoomOf(intent)) continue;
    const row = await deps.store.byKey(stakeKey(intent.id));
    if (!row) {
      // Claimed but never queued (died before sending): nothing moved.
      await admin.from("stake_intents").update({ status: "failed", error: "never sent" }).eq("id", intent.id);
      handled++;
      continue;
    }
    if (row.status === "queued" || row.status === "sent") continue; // the queue is still on it
    let draft: StakeDraft;
    try {
      draft = draftOf(intent);
    } catch {
      continue; // unreadable: left for an operator (visible in Admin)
    }
    const res = await afterStakeTx(admin, intent.user_id, intent, draft, row).catch(() => null);
    if (res && !("pending" in res && res.pending)) handled++;
  }
  return handled;
}

/**
 * A new room's stake that landed on chain but whose room the database never
 * recorded, and that couldn't be refunded before kick-off (or whose refund
 * failed): nothing else would ever pay it, because settlement only visits
 * rooms in the database. The resolver voids the room on chain and, after the
 * usual 30-minute window, everyone in it gets their stake back. Safe to run
 * every minute: each step is keyed and skipped once the chain shows it.
 * A join needs none of this: its room exists, and settlement pays every stake
 * the contract holds.
 */
export async function returnUnrecordedRooms(admin: Admin, nowSeconds = Math.floor(Date.now() / 1000)): Promise<number> {
  if (!elysiumReady() || !roleConfigured("resolver")) return 0;
  const deps = queueDeps(admin);
  const cols = "id, kind, room_id, payload, wallet_address, amount_cents, error";

  // Refunds that were queued: finished ones are recorded; failed ones fall to the void below.
  const { data: queued } = await admin.from("stake_intents").select(cols).eq("status", "failed").like("error", "refund_queued:%").limit(50);
  for (const intent of (queued ?? []) as (IntentLike & { error: string })[]) {
    const row = await deps.store.byKey(refundKey(intent.id));
    if (!row || row.status === "queued" || row.status === "sent") continue;
    const error = row.status === "confirmed" ? `refunded:${row.tx_hash}` : "paid_by_settlement";
    await admin.from("stake_intents").update({ error }).eq("id", intent.id).eq("error", intent.error);
  }

  const { data } = await admin.from("stake_intents").select(cols).eq("status", "failed").eq("kind", "create").eq("error", "paid_by_settlement").limit(50);
  let returned = 0;
  for (const intent of (data ?? []) as IntentLike[]) {
    const roomId = elysiumRoomOf(intent);
    if (!roomId) continue;
    // Recorded after all (a racing request wrote it): settlement pays it like any room.
    const { data: room, error: roomError } = await admin.from("rooms").select("id").eq("id", roomId).maybeSingle();
    if (roomError) continue; // can't tell whether the room exists: never void on a guess
    if (room) {
      await admin.from("stake_intents").update({ error: "room_recorded" }).eq("id", intent.id);
      continue;
    }
    const res = await payRoomOnChain(deps, cfg(), roomId, "void", nowSeconds).catch((e) => {
      console.error(`[settlement] unrecorded elysium room ${roomId}:`, e instanceof Error ? e.message : e);
      return null;
    });
    if (!res || res.state === "waiting") continue;
    const staker = evmAddress(intent.wallet_address);
    const tx = res.state === "paid" && staker ? res.paid.get(staker)?.tx : undefined;
    await admin
      .from("stake_intents")
      .update({ error: res.state === "no_room" ? "never_landed" : tx ? `returned:${tx}` : "returned" })
      .eq("id", intent.id);
    returned++;
  }
  return returned;
}
