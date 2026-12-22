// Server-only. Paying a room whose stakes are held by RivalyRooms on Elysium
// (custody 'elysium'). Who won is decided exactly as for every room
// (settle.ts → decide); the chain does the paying (chain/rooms.ts) and is the
// record of who's been paid, so a re-run or a racing run never pays twice.
// The database mirrors it: entries get is_winner / payout_cents / the payout
// transaction, and the room is marked settled or refunded once everyone the
// contract owes has been paid.
//
// Host and Rivaly fees stay in the contract: the host claims theirs from it,
// Rivaly's is collected to the treasury (chain/fees.ts). They go in the same
// ledger as every fee (room_fees), labelled chain 'elysium', so they show in
// the host's balance and Admin, and only an Elysium claim can pay them.

import type { Address } from "viem";
import { getAddress } from "viem";
import type { createAdminClient } from "@/lib/supabase/admin";
import { chainConfig, elysium } from "../chain/config.ts";
import { payRoomOnChain, watchUndecidedRoom } from "../chain/rooms.ts";
import { roleConfigured } from "../chain/server.ts";
import { elysiumReady, queueDeps } from "../chain/stake-flow.ts";
import { sendResultAlert } from "../telegram/result-alert.ts";
import { planSettlement } from "./payouts.ts";
import { roomsWithMatches } from "./room-match.ts";

type Admin = ReturnType<typeof createAdminClient>;
type State = "paying" | "settled" | "refunded";

interface ElysiumRoom {
  id: string;
  creator_id: string;
}

interface EntryRow {
  id: string;
  side: "yes" | "no";
  amount_cents: number;
  payout_cents: number | null;
  profile: { evm_wallet_address: string | null } | null;
}

/**
 * Tells the team a real-money result was posted, while there's still time to
 * hold it. Rooms where everyone took one side are only refunds: no alert.
 */
async function alertTeam(admin: Admin, roomId: string, r: { outcome: "yes" | "no" | "void"; payableAt: number; yesCents: number; noCents: number; mismatch?: string }, nowSeconds: number) {
  if (chainConfig()?.chain.id !== elysium.id) return;
  if (!r.mismatch && (r.yesCents === 0 || r.noCents === 0)) return;
  await sendResultAlert(
    admin,
    async () => {
      const [room] = await roomsWithMatches(admin, { id: roomId });
      const m = room?.match ?? null;
      return {
        roomId,
        prediction: room?.prediction ?? "Room",
        match: m ? { home: m.home_team, away: m.away_team, homeScore: m.home_score, awayScore: m.away_score } : null,
        ...r,
      };
    },
    roomId,
    nowSeconds,
  );
}

/**
 * For a room the database hasn't decided: checks the chain holds no result,
 * and holds and reports one if it does (a result we didn't post). Never throws.
 */
export async function watchElysiumRoom(admin: Admin, roomId: string, now = Date.now()): Promise<void> {
  const cfg = chainConfig();
  if (!cfg || !elysiumReady()) return;
  try {
    const nowSeconds = Math.floor(now / 1000);
    const r = await watchUndecidedRoom(queueDeps(admin), cfg, roomId, nowSeconds);
    if (!r) return;
    const detail = `chain ${r.outcome} before we decided${r.held ? ", held" : r.holdable ? (roleConfigured("guardian") ? ", holding" : ", no guardian key") : ", too late to hold"}`;
    console.error(`[settlement] elysium room ${roomId}: UNEXPECTED RESULT ${detail}`);
    await admin
      .from("platform_events")
      .insert({ type: "SYSTEM_ERROR", room_id: roomId, source: "settlement", status: "failed", metadata: { kind: "result_mismatch", detail } })
      .then(() => undefined, () => undefined);
    await alertTeam(admin, roomId, { outcome: r.outcome, payableAt: 0, yesCents: r.yesCents, noCents: r.noCents, mismatch: detail }, nowSeconds);
  } catch (e) {
    console.error(`[settlement] elysium room ${roomId}: watch failed:`, e instanceof Error ? e.message : e);
  }
}

/**
 * The match's kick-off in seconds when it's under way (live or finished), so
 * the chain may close stakes early if it kicked off before the room's cut-off.
 * Null otherwise, or if it can't be read.
 */
async function movedKickoff(admin: Admin, roomId: string): Promise<number | null> {
  const { data: room } = await admin.from("rooms").select("match_id").eq("id", roomId).maybeSingle();
  if (!room?.match_id) return null;
  const { data: m } = await admin.from("matches").select("kickoff_at, status").eq("id", room.match_id).maybeSingle();
  if (!m || (m.status !== "live" && m.status !== "finished")) return null;
  return Math.floor(+new Date(m.kickoff_at as string) / 1000);
}

export async function payElysiumRoom(admin: Admin, room: ElysiumRoom, decided: "yes" | "no" | "void", now = Date.now()): Promise<State> {
  const cfg = chainConfig();
  if (!cfg || !elysiumReady() || !roleConfigured("resolver")) {
    console.error(`[settlement] elysium room ${room.id}: Elysium isn't configured (chain settings, relayer and resolver keys)`);
    return "paying";
  }

  const res = await payRoomOnChain(queueDeps(admin), cfg, room.id, decided, Math.floor(now / 1000), undefined, await movedKickoff(admin, room.id));
  if (res.state === "no_room") {
    // Every Elysium entry is written only after its stake is on chain, so this shouldn't happen.
    console.error(`[settlement] elysium room ${room.id}: no room on chain`);
    return "paying";
  }

  if (res.state === "waiting" && res.mismatch) {
    // Loud: someone or something posted a result we didn't decide.
    console.error(`[settlement] elysium room ${room.id}: RESULT MISMATCH ${res.detail}`);
    await admin
      .from("platform_events")
      .insert({ type: "SYSTEM_ERROR", room_id: room.id, source: "settlement", status: "failed", metadata: { kind: "result_mismatch", detail: res.detail } })
      .then(() => undefined, () => undefined);
    if (res.outcome) await alertTeam(admin, room.id, { outcome: res.outcome, payableAt: 0, yesCents: res.yesCents ?? 0, noCents: res.noCents ?? 0, mismatch: res.detail ?? "mismatch" }, Math.floor(now / 1000));
    return "paying";
  }

  // The chain's outcome is the one that's paid (void at expiry, or the owner's
  // correction); the database follows it.
  if (res.outcome && res.outcome !== decided) {
    await admin.from("rooms").update({ resolved_outcome: res.outcome }).eq("id", room.id);
  }
  if (res.state === "waiting") {
    if (res.outcome && res.payableAt) {
      await alertTeam(admin, room.id, { outcome: res.outcome, payableAt: res.payableAt, yesCents: res.yesCents ?? 0, noCents: res.noCents ?? 0 }, Math.floor(now / 1000));
    }
    return "paying";
  }

  const { data } = await admin
    .from("entries")
    .select("id, side, amount_cents, payout_cents, profile:profiles(evm_wallet_address)")
    .eq("room_id", room.id)
    .not("stake_tx_signature", "is", null)
    .order("created_at", { ascending: true });
  const entries = (data ?? []) as unknown as EntryRow[];
  const rates = { rivalyBps: res.room.rivalyBps, hostBps: res.room.hostBps };
  const plan = planSettlement(
    entries.map((e) => ({ id: e.id, side: e.side, amountCents: e.amount_cents })),
    res.outcome,
    rates,
  );
  if (plan.rivalyCents !== res.room.rivalyFeeCents || plan.hostCents !== res.room.hostFeeCents) {
    // The chain held a stake the database didn't (an orphan): the chain's numbers were paid.
    console.error(
      `[settlement] elysium room ${room.id}: fees on chain ${res.room.rivalyFeeCents}+${res.room.hostFeeCents}c, database plan ${plan.rivalyCents}+${plan.hostCents}c`,
    );
  }
  await admin.from("rooms").update({ fee_plan: rates }).eq("id", room.id).is("fee_plan", null);

  const walletOf = (e: EntryRow): Address | null => {
    try {
      return e.profile?.evm_wallet_address ? getAddress(e.profile.evm_wallet_address) : null;
    } catch {
      return null;
    }
  };
  for (const p of plan.payouts) {
    const entry = entries.find((e) => e.id === p.entryId)!;
    const w = walletOf(entry);
    const onChain = w ? res.paid.get(w) : undefined;
    if (onChain) {
      // Paid in this run: the chain's amount and transaction.
      await admin
        .from("entries")
        .update({ is_winner: p.isWinner, payout_cents: onChain.cents, payout_tx_signature: onChain.tx })
        .eq("id", p.entryId);
    } else if (entry.payout_cents === null) {
      // Owed nothing (a loser), or paid in an earlier run that didn't get this far.
      await admin.from("entries").update({ is_winner: p.isWinner, payout_cents: p.cents }).eq("id", p.entryId);
    }
  }

  // The fees the contract froze, once (the room is settled on chain, so they're in it).
  const feeRows = [
    ...(res.room.rivalyFeeCents > 0 ? [{ room_id: room.id, kind: "rivaly", recipient_id: null, cents: res.room.rivalyFeeCents, chain: "elysium" }] : []),
    ...(res.room.hostFeeCents > 0 ? [{ room_id: room.id, kind: "host", recipient_id: room.creator_id, cents: res.room.hostFeeCents, chain: "elysium" }] : []),
  ];
  if (feeRows.length > 0) {
    const { error } = await admin.from("room_fees").upsert(feeRows, { onConflict: "room_id,kind", ignoreDuplicates: true });
    if (error) {
      console.error(`[settlement] elysium room ${room.id}: fee rows: ${error.message}`);
      return "paying";
    }
  }

  const final: State = res.outcome === "void" || plan.payouts.every((p) => p.isWinner === null) ? "refunded" : "settled";
  await admin.from("rooms").update({ status: final, settled_at: new Date(now).toISOString() }).eq("id", room.id).in("status", ["open", "live"]);
  return final;
}
