// Server-only settlement engine. Runs every minute (see /api/cron/settle)
// and opportunistically when a room is viewed. Every step is idempotent: it
// can run twice, crash half-way, or race another run, and nobody is paid
// twice or skipped.

import { syncNetwork } from "@/lib/chain/network";
import { createAdminClient } from "@/lib/supabase/admin";
import type { MarketSideDefinition, MatchStatus } from "@/lib/types";
import { decideSettlement, eventFact, resolveMarket, type MatchEventFact, type MatchFacts, type Pending } from "./resolve";
import { payElysiumRoom, watchElysiumRoom } from "./settle-elysium";
import { recoverGifts } from "@/lib/gifts/gifts";
import { elysiumReady, recoverElysiumStakes, returnUnrecordedRooms } from "@/lib/chain/stake-flow";
import { recoverTips } from "@/lib/tips/flow";
import { recoverElysiumClaims } from "@/lib/chain/fees";

type Admin = ReturnType<typeof createAdminClient>;

export type RoomSettleResult =
  | { roomId: string; state: "skipped" | "open" | "pending" | "paying" | "settled" | "refunded"; detail?: string };

interface RoomRow {
  id: string;
  status: string;
  match_id: string;
  market_side_definition: MarketSideDefinition | null;
  resolved_outcome: "yes" | "no" | "void" | null;
  pending_outcome: "yes" | "no" | null;
  pending_since: string | null;
  creator_id: string;
  fee_bps: number;
  host_fee_bps: number;
  fee_plan: FeePlan | null;
  /** Who holds the stakes. Every room that can still be open is held by RivalyRooms on Elysium (settle-elysium.ts). */
  custody: "wallet" | "program" | "elysium";
}

const SETTLEMENT_ACTIONS = ["halftime_finalised", "penalty", "var", "var_end", "instant_replay", "instant_replay_end", "action_discarded", "action_amend", "goal"];

async function loadMatch(admin: Admin, matchId: string): Promise<{ facts: MatchFacts; kickoffAt: string; disputed: boolean; events: MatchEventFact[] } | null> {
  const { data: m, error: matchError } = await admin
    .from("matches")
    .select(
      "status, score_disputed, kickoff_at, home_score, away_score, home_score_ht, away_score_ht, home_corners, away_corners, home_yellow_cards, away_yellow_cards, home_red_cards, away_red_cards, home_touchdowns, away_touchdowns, home_field_goals, away_field_goals, went_to_overtime",
    )
    .eq("id", matchId)
    .maybeSingle();
  // A match or its events we couldn't read decides nothing: the room waits for the next pass.
  if (matchError) console.error(`[settlement] match ${matchId} unreadable:`, matchError.message);
  if (matchError || !m) return null;
  // Only the actions the rules read (resolve.ts). A match is ~1000 stored
  // records now that possession states are kept, and one request returns at
  // most 1000 — reading everything could silently drop a late penalty or
  // the half-time whistle.
  const { data: ev, error: evError } = await admin
    .from("match_events")
    .select("action, occurred_at, payload")
    .eq("match_id", matchId)
    .in("action", SETTLEMENT_ACTIONS);
  if (evError || !ev) {
    console.error(`[settlement] events of match ${matchId} unreadable:`, evError?.message);
    return null;
  }
  // An event the feed later discarded (reported in error) never happened —
  // e.g. a penalty first reported then withdrawn mustn't lock a "penalty"
  // room. The discard itself stays, so correctedSince() still sees it.
  const discarded = new Set<unknown>(
    ev.filter((e) => e.action === "action_discarded").map((e) => (e.payload as { _eid?: number } | null)?._eid).filter((id) => typeof id === "number"),
  );
  const kept = ev.filter((e) => e.action === "action_discarded" || !discarded.has((e.payload as { _eid?: number } | null)?._eid));
  return {
    kickoffAt: m.kickoff_at,
    disputed: m.score_disputed === true,
    facts: {
      status: m.status as MatchStatus,
      homeScore: m.home_score,
      awayScore: m.away_score,
      homeScoreHt: m.home_score_ht,
      awayScoreHt: m.away_score_ht,
      homeCorners: m.home_corners,
      awayCorners: m.away_corners,
      homeYellowCards: m.home_yellow_cards,
      awayYellowCards: m.away_yellow_cards,
      homeRedCards: m.home_red_cards,
      awayRedCards: m.away_red_cards,
      homeTouchdowns: m.home_touchdowns,
      awayTouchdowns: m.away_touchdowns,
      homeFieldGoals: m.home_field_goals,
      awayFieldGoals: m.away_field_goals,
      sinceKickoffMs: Date.now() - +new Date(m.kickoff_at),
      wentToOvertime: m.went_to_overtime,
    },
    events: kept.map((e) => eventFact(e.action as string, e.occurred_at as string, e.payload as Record<string, unknown> | null)),
  };
}

/** After kick-off, how long a room waits for a stake sent just before it to land before counting the sides. */
export const UNOPPOSED_GRACE_MS = 10 * 60_000;

/**
 * Only one side has money in the room, and no stake is still on its way to the
 * chain. Any read failing counts as "not sure", never as unopposed.
 */
async function unopposed(admin: Admin, roomId: string): Promise<boolean> {
  const { data: entries, error } = await admin.from("entries").select("side").eq("room_id", roomId);
  if (error || !entries) return false;
  if (new Set(entries.map((e) => e.side)).size >= 2) return false;
  const { count, error: intentError } = await admin
    .from("stake_intents")
    .select("id", { count: "exact", head: true })
    .eq("room_id", roomId)
    .eq("status", "submitted");
  return !intentError && (count ?? 0) === 0;
}

/** Claim the result exactly once — a racing run gets nothing back. */
async function claim(admin: Admin, roomId: string, outcome: "yes" | "no" | "void", now: number): Promise<{ outcome: "yes" | "no" | "void" | null; state: RoomSettleResult["state"] }> {
  const { data: claimed } = await admin
    .from("rooms")
    .update({ resolved_outcome: outcome, resolved_at: new Date(now).toISOString(), pending_outcome: null, pending_since: null })
    .eq("id", roomId)
    .is("resolved_outcome", null)
    .select("id")
    .maybeSingle();
  return claimed ? { outcome, state: "paying" } : { outcome: null, state: "skipped" };
}

/** Step 1-2: decide the room, honouring the safety window. Returns the claimed outcome, or null while undecided. */
async function decide(admin: Admin, room: RoomRow, now: number): Promise<{ outcome: "yes" | "no" | "void" | null; state: RoomSettleResult["state"] }> {
  if (room.resolved_outcome) return { outcome: room.resolved_outcome, state: "paying" };

  const match = await loadMatch(admin, room.match_id);
  if (!match) return { outcome: null, state: "skipped" };
  // Stakes close at kickoff: the room goes live and stops taking entries.
  if (room.status === "open" && (match.facts.status !== "scheduled" || +new Date(match.kickoffAt) <= now)) {
    await admin.from("rooms").update({ status: "live" }).eq("id", room.id).eq("status", "open");
  }

  // Nobody took the other side by kick-off: there's no one to beat, so every
  // stake goes back now rather than waiting on a result that can't change it.
  if (+new Date(match.kickoffAt) + UNOPPOSED_GRACE_MS <= now && (await unopposed(admin, room.id))) {
    return claim(admin, room.id, "void", now);
  }

  // The data provider's two records of this match disagree on the score: no
  // payout until an admin confirms the real result (and clears the flag).
  if (match.disputed) return { outcome: null, state: "open" };

  const pending: Pending | null =
    room.pending_outcome && room.pending_since ? { outcome: room.pending_outcome, since: +new Date(room.pending_since) } : null;
  const resolution = resolveMarket(room.market_side_definition, match.facts, match.events);
  const decision = decideSettlement(resolution, pending, match.events, now);

  if (decision.action === "hold") {
    const next = decision.pending;
    const changed = next?.outcome !== pending?.outcome || next?.since !== pending?.since;
    if (changed) {
      await admin
        .from("rooms")
        .update({ pending_outcome: next?.outcome ?? null, pending_since: next ? new Date(next.since).toISOString() : null })
        .eq("id", room.id)
        .is("resolved_outcome", null);
    }
    return { outcome: null, state: next ? "pending" : "open" };
  }

  return claim(admin, room.id, decision.outcome, now);
}

/** A room's fee rates, frozen when it settles (rooms.fee_plan). */
interface FeePlan {
  rivalyBps: number;
  hostBps: number;
}

export async function settleRoom(roomId: string, now = Date.now()): Promise<RoomSettleResult> {
  if (!elysiumReady()) return { roomId, state: "skipped", detail: "Elysium isn't configured" };
  const admin = createAdminClient();
  const { data: room } = await admin
    .from("rooms")
    .select("id, status, match_id, market_side_definition, resolved_outcome, pending_outcome, pending_since, creator_id, fee_bps, host_fee_bps, fee_plan, custody")
    .eq("id", roomId)
    .maybeSingle<RoomRow>();
  if (!room || !["open", "live"].includes(room.status)) return { roomId, state: "skipped" };

  const { outcome, state } = await decide(admin, room, now);
  if (!outcome) {
    // Undecided here means no result on chain either; one that shows up anyway
    // is held and reported. Only when this run really found the room undecided
    // ("skipped" can mean another run just claimed and posted it), and checked
    // again fresh, so a run racing ours never holds our own result.
    if (room.custody === "elysium" && (state === "open" || state === "pending")) {
      const { data: fresh } = await admin.from("rooms").select("resolved_outcome, status").eq("id", room.id).maybeSingle();
      if (fresh && fresh.resolved_outcome === null && ["open", "live"].includes(fresh.status as string)) await watchElysiumRoom(admin, room.id, now);
    }
    return { roomId, state };
  }
  if (room.custody === "elysium") return { roomId, state: await payElysiumRoom(admin, room, outcome, now) };
  // Solana rooms all finished before the Solana code was retired (tag solana-archive).
  return { roomId, state: "skipped", detail: `no payer for custody '${room.custody}'` };
}

export interface SettleRunResult {
  rooms: RoomSettleResult[];
  recovered: number;
}

/** One settlement pass over every room that could need attention, within a time budget. */
/**
 * The rooms a pass visits, soonest first: those whose stakes close within six
 * hours (or already have), and any further out whose match has changed (it
 * kicked off, finished, was postponed or cancelled, or moved within six
 * hours). A room that already has its result, such as one voided early, is
 * always visited: its money is owed however far off the match is.
 * A room on a match months away that nothing has happened to has
 * nothing to settle and mustn't take a slot from one that does.
 */
async function dueRoomIds(admin: Admin): Promise<string[]> {
  const soon = new Date(Date.now() + 6 * 3600_000).toISOString();
  const [{ data: near }, { data: far }] = await Promise.all([
    admin
      .from("rooms")
      .select("id")
      .in("status", ["open", "live"])
      .or(`chain_lock_at.is.null,chain_lock_at.lte.${soon}`)
      .order("chain_lock_at", { ascending: true, nullsFirst: true })
      .limit(200),
    admin.from("rooms").select("id, match_id, resolved_outcome").in("status", ["open", "live"]).gt("chain_lock_at", soon).limit(1000),
  ]);
  const ids = ((near ?? []) as { id: string }[]).map((r) => r.id);
  const farRooms: { id: string; match_id: string }[] = [];
  for (const r of (far ?? []) as { id: string; match_id: string; resolved_outcome: string | null }[]) {
    if (r.resolved_outcome) ids.push(r.id);
    else farRooms.push(r);
  }
  const matchIds = [...new Set(farRooms.map((r) => String(r.match_id)))];
  const moved = new Set<string>();
  // In batches, so the request stays a sensible size.
  for (let i = 0; i < matchIds.length; i += 150) {
    const { data: changed } = await admin
      .from("matches")
      .select("id")
      .in("id", matchIds.slice(i, i + 150))
      .or(`status.neq.scheduled,kickoff_at.lte.${soon}`);
    for (const m of (changed ?? []) as { id: string }[]) moved.add(String(m.id));
  }
  for (const r of farRooms) if (moved.has(String(r.match_id))) ids.push(r.id);
  return ids;
}

export async function settleDueRooms(budgetMs = 45_000): Promise<SettleRunResult> {
  // Payouts keep running while money is paused: that's how a network empties before a switch.
  await syncNetwork();
  if (!elysiumReady()) return { rooms: [], recovered: 0 };
  const started = Date.now();
  const admin = createAdminClient();
  const data = await dueRoomIds(admin);

  const rooms: RoomSettleResult[] = [];
  for (const id of data) {
    if (Date.now() - started > budgetMs) break;
    try {
      rooms.push(await settleRoom(id));
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      rooms.push({ roomId: id, state: "skipped", detail });
      // Visible in /admin → Settlement → Failed (best-effort).
      await admin
        .from("platform_events")
        .insert({ type: "SETTLEMENT_FAILED", room_id: id, source: "settlement", status: "failed", metadata: { error: detail.slice(0, 300) } })
        .then(() => undefined, () => undefined);
    }
  }
  const recovered = await recoverElysiumStakes(admin).catch((e) => {
    console.error("[settlement] elysium stake recovery:", e instanceof Error ? e.message : e);
    return 0;
  });
  // After the stakes: a gift ends up wherever its stake did.
  await recoverGifts(admin).catch((e) => console.error("[settlement] free stake recovery:", e instanceof Error ? e.message : e));
  await recoverElysiumClaims(admin).catch((e) => console.error("[settlement] elysium claim recovery:", e instanceof Error ? e.message : e));
  await recoverTips(admin).catch((e) => console.error("[settlement] tip recovery:", e instanceof Error ? e.message : e));
  await returnUnrecordedRooms(admin).catch((e) => console.error("[settlement] elysium unrecorded rooms:", e instanceof Error ? e.message : e));

  return { rooms, recovered };
}
