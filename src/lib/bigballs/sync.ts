// Big Balls → Supabase: fixtures (a few times a day) and live scores (only
// for matches with a room on them). Shared by the Render worker and the
// app's cron route; the database client is injected so one copy of this
// logic serves both (same pattern as src/lib/txline/apply-scores.ts).
// Limits, timing and why:

import { bbGet, syncUsage, usedToday } from "./client";
import { BACKFILL_BUDGET, fetchBoxScore, nameGoals } from "./extras";
import {
  confirmFinal,
  CONFIRM_MS,
  DAILY_LIMIT,
  goalsBetween,
  goalsWithdrawn,
  LATE_AFTER_MS,
  LATE_EVERY_MS,
  LATE_UNTIL_MS,
  mapStatus,
  nextDelay,
  RESERVE,
  voidDecision,
  ticksStillNeeded,
  type BbMatch,
  type PendingFinal,
} from "./logic";

// Structural on purpose: the worker installs its own supabase-js, whose
// client type is nominal, so a shared import would give two incompatible
// types for the same class.
/* eslint-disable @typescript-eslint/no-explicit-any */
export type Db = { from(table: string): any };

interface Comp {
  competition_id: number;
  name: string;
  provider_code: string;
}

async function comps(db: Db): Promise<Comp[]> {
  const { data, error } = await db
    .from("tracked_competitions")
    .select("competition_id, name, provider_code")
    .eq("provider", "bigballs")
    .eq("enabled", true);
  if (error) throw new Error(`tracked_competitions: ${error.message}`);
  return ((data ?? []) as Comp[]).filter((c) => c.provider_code);
}

// ── Fixtures ─────────────────────────────────────────────────────────

const TWIN_WINDOW_MS = 3 * 3600_000;
const norm = (s: string) => s.trim().toLowerCase();

/** Same two teams, same way round, kicking off within a few hours: the same match. */
function sameFixture(home: string, away: string, kickoff: string, m: BbMatch): boolean {
  return norm(home) === norm(m.home.name) && norm(away) === norm(m.away.name) && Math.abs(+new Date(kickoff) - +new Date(m.kickoff_utc)) <= TWIN_WINDOW_MS;
}

export interface FixturesResult {
  leagues: number;
  fetched: number;
  upserted: number;
  errors: string[];
}

/**
 * Upcoming and recent matches for every enabled league — one call each.
 * Writes fixture facts only (teams, kickoff); status and score belong to the
 * live poller, except postponements/cancellations (so their rooms refund) and
 * results for matches nobody had a room on.
 */
interface VoidRow {
  id: string;
  status: string;
  home_score: number | null;
  away_score: number | null;
  void_seen_at: string | null;
  void_seen_status: string | null;
}

/** Records or acts on a "postponed"/"cancelled" reading (see voidDecision). */
async function seenVoid(db: Db, row: VoidRow, seen: "postponed" | "cancelled", now: number): Promise<void> {
  const nowIso = new Date(now).toISOString();
  const decision = voidDecision(
    { status: row.status, homeScore: row.home_score, awayScore: row.away_score, voidSeenAt: row.void_seen_at, voidSeenStatus: row.void_seen_status },
    seen,
    now,
  );
  if (decision === "remember") {
    await db.from("matches").update({ void_seen_at: nowIso, void_seen_status: seen }).eq("id", row.id);
  } else if (decision === "void") {
    await db.from("matches").update({ status: seen, updated_at: nowIso }).eq("id", row.id).in("status", ["scheduled"]);
  } else if (decision === "flag") {
    console.error(`[bigballs] match ${row.id} is ${row.status} but the provider says ${seen}: left for a person to check`);
  }
}

export async function syncFixtures(db: Db, key: string): Promise<FixturesResult> {
  const result: FixturesResult = { leagues: 0, fetched: 0, upserted: 0, errors: [] };
  for (const comp of await comps(db)) {
    let list: BbMatch[];
    try {
      list = await bbGet<BbMatch[]>(`/v1/matches?league=${comp.provider_code}&limit=200`, key);
    } catch (e) {
      result.errors.push(`${comp.provider_code}: ${(e as Error).message}`);
      continue;
    }
    result.leagues += 1;
    let football = list.filter((m) => m.sport === "football" && m.id && m.home?.name && m.away?.name);
    result.fetched += football.length;
    if (football.length === 0) continue;

    // Big Balls sometimes lists one match twice under two ids (and the two
    // can disagree on the score). Keep one row per match — the one already
    // stored, else the first seen — and remember the twin's id on it, so the
    // live poller can compare them before anyone is paid.
    const kicks = football.map((m) => +new Date(m.kickoff_utc));
    const { data: storedRows } = await db
      .from("matches")
      .select("id, provider_ref, home_team, away_team, kickoff_at, alt_provider_refs")
      .eq("provider", "bigballs")
      .eq("competition_id", comp.competition_id)
      .gte("kickoff_at", new Date(Math.min(...kicks) - TWIN_WINDOW_MS).toISOString())
      .lte("kickoff_at", new Date(Math.max(...kicks) + TWIN_WINDOW_MS).toISOString());
    const stored = (storedRows ?? []) as { id: string; provider_ref: string; home_team: string; away_team: string; kickoff_at: string; alt_provider_refs: string[] | null }[];
    const storedRefs = new Set(stored.map((s) => s.provider_ref));
    const kept: BbMatch[] = [];
    for (const m of football) {
      if (storedRefs.has(m.id)) {
        kept.push(m);
        continue;
      }
      const twinRow = stored.find((s) => sameFixture(s.home_team, s.away_team, s.kickoff_at, m));
      if (twinRow) {
        const alts = twinRow.alt_provider_refs ?? [];
        if (!alts.includes(m.id)) {
          await db.from("matches").update({ alt_provider_refs: [...alts, m.id] }).eq("id", twinRow.id);
          twinRow.alt_provider_refs = [...alts, m.id];
        }
        continue;
      }
      if (kept.some((k) => sameFixture(k.home.name, k.away.name, k.kickoff_utc, m))) continue; // twin in this same response: the first one wins
      kept.push(m);
    }
    football = kept;

    const rows = football.map((m) => ({
      provider: "bigballs",
      provider_ref: m.id,
      competition_id: comp.competition_id,
      competition: comp.name,
      sport_id: 1,
      home_team: m.home.name,
      away_team: m.away.name,
      kickoff_at: new Date(m.kickoff_utc).toISOString(),
      updated_at: new Date().toISOString(),
    }));
    const { error, count } = await db.from("matches").upsert(rows, { onConflict: "provider,provider_ref", count: "exact" });
    if (error) {
      result.errors.push(`${comp.provider_code}: upsert ${error.message}`);
      continue;
    }
    result.upserted += count ?? rows.length;

    // Postponed / cancelled: once confirmed, so rooms on them void and refund.
    for (const m of football.filter((x) => x.status === "postponed" || x.status === "cancelled")) {
      const { data: row } = await db
        .from("matches")
        .select("id, status, home_score, away_score, void_seen_at, void_seen_status")
        .eq("provider", "bigballs")
        .eq("provider_ref", m.id)
        .maybeSingle();
      if (row) await seenVoid(db, row as VoidRow, m.status as "postponed" | "cancelled", Date.now());
    }

    // Results for matches with no room: no money rides on them, so no need
    // to wait out the live poller's confirmation.
    const finished = football.filter((x) => x.status === "finished" && x.score?.home != null && x.score?.away != null);
    if (finished.length > 0) {
      const { data: ours } = await db
        .from("matches")
        .select("id, provider_ref, kickoff_at")
        .eq("provider", "bigballs")
        .neq("status", "finished")
        .in("provider_ref", finished.map((m) => m.id));
      const ids = ((ours ?? []) as { id: string; provider_ref: string; kickoff_at: string }[]);
      if (ids.length > 0) {
        const { data: roomed } = await db.from("rooms").select("match_id").in("match_id", ids.map((r) => r.id));
        const withRooms = new Set(((roomed ?? []) as { match_id: string }[]).map((r) => r.match_id));
        // A match with rooms is the live poller's, unless it's long past its
        // live window: then the provider's final is settled news, so take it
        // here too (a backstop for the late poller below).
        const longOver = (r: { kickoff_at: string }) => Date.now() - +new Date(r.kickoff_at) > LATE_AFTER_MS;
        for (const row of ids.filter((r) => !withRooms.has(r.id) || longOver(r))) {
          const m = finished.find((x) => x.id === row.provider_ref)!;
          await db.from("matches").update({ status: "finished", home_score: m.score!.home, away_score: m.score!.away, updated_at: new Date().toISOString() }).eq("id", row.id);
        }
      }
    }
  }

  // Extras for recent results that missed them (no room, or finished between
  // polls): only while the day is quiet, a few per run.
  if (usedToday() < BACKFILL_BUDGET) {
    const since = new Date(Date.now() - 48 * 3600_000).toISOString();
    const { data: bare } = await db
      .from("matches")
      .select("id, provider_ref, home_team, away_team")
      .eq("provider", "bigballs")
      .eq("status", "finished")
      .is("box_score", null)
      .gte("kickoff_at", since)
      .order("kickoff_at", { ascending: false })
      .limit(8);
    for (const m of (bare ?? []) as { id: string; provider_ref: string; home_team: string; away_team: string }[]) {
      if (usedToday() >= BACKFILL_BUDGET) break;
      try {
        await nameGoals(db, key, m);
        if (!(await fetchBoxScore(db, key, m))) {
          // No statistics from the provider: mark it so we don't ask again.
          await db.from("matches").update({ box_score: { none: true } }).eq("id", m.id);
        }
      } catch (e) {
        result.errors.push(`extras ${m.provider_ref}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  return result;
}

// ── Live ─────────────────────────────────────────────────────────────

interface HotMatch {
  id: string;
  provider_ref: string;
  /** The provider's other ids for this same match (see syncFixtures). */
  alt_provider_refs: string[] | null;
  home_team: string;
  away_team: string;
  competition_id: number;
  kickoff_at: string;
  status: string;
  home_score: number | null;
  away_score: number | null;
}

export interface LiveResult {
  polled: number;
  calls: number;
  goals: number;
  confirmedFinals: number;
  /** When to poll again. */
  delayMs: number;
  errors: string[];
}

// Full-time sightings waiting out the confirmation window. In memory: a
// restart only means waiting the window again, never paying early.
const pendingFinals = new Map<string, PendingFinal>();

const IDLE_MS = 5 * 60_000;
const LOOKAHEAD_MS = 2 * 60_000;
// When each league-day was last asked about its late matches (logic.ts LATE_*).
const lateAskedAt = new Map<string, number>();

/**
 * One live pass: every match with a room that's kicking off or under way,
 * grouped so one call covers each league's day. Goals come from score
 * changes; full time only counts once it has held (logic.ts confirmFinal).
 */
export async function pollLive(db: Db, key: string, now = Date.now()): Promise<LiveResult> {
  const out: LiveResult = { polled: 0, calls: 0, goals: 0, confirmedFinals: 0, delayMs: IDLE_MS, errors: [] };
  const endOfDay = Date.parse(new Date(now).toISOString().slice(0, 10) + "T00:00:00Z") + 86_400_000;

  const { data: candidates, error } = await db
    .from("matches")
    .select("id, provider_ref, alt_provider_refs, home_team, away_team, competition_id, kickoff_at, status, home_score, away_score")
    .eq("provider", "bigballs")
    .in("status", ["scheduled", "live"])
    .lte("kickoff_at", new Date(endOfDay).toISOString())
    .gte("kickoff_at", new Date(now - LATE_UNTIL_MS).toISOString());
  if (error) throw new Error(`matches: ${error.message}`);
  const today = (candidates ?? []) as HotMatch[];
  if (today.length === 0) return out;

  // Only matches with money on them are polled live.
  const { data: roomed } = await db.from("rooms").select("match_id").in("status", ["open", "live"]).in("match_id", today.map((m) => m.id));
  const withRooms = new Set(((roomed ?? []) as { match_id: string }[]).map((r) => r.match_id));
  const moneyToday = today.filter((m) => withRooms.has(m.id));
  if (moneyToday.length === 0) return out;

  const codeOf = new Map((await comps(db)).map((c) => [c.competition_id, c.provider_code]));
  const groupOf = (m: HotMatch) => `${codeOf.get(Number(m.competition_id))}:${m.kickoff_at.slice(0, 10)}`;
  const isLate = (m: HotMatch) => now - +new Date(m.kickoff_at) > LATE_AFTER_MS;
  const current = moneyToday.filter((m) => !isLate(m));
  const dueNow = current.filter((m) => +new Date(m.kickoff_at) - LOOKAHEAD_MS <= now);
  // Late ones: hourly per league-day, or soon after a final is seen (to confirm
  // it), and never out of the budget held back for today's live finals.
  const lateDue =
    usedToday() < DAILY_LIMIT - RESERVE
      ? moneyToday.filter(isLate).filter((m) => {
          const seen = pendingFinals.get(m.id);
          return now - (lateAskedAt.get(groupOf(m)) ?? 0) >= LATE_EVERY_MS || (seen !== undefined && now - seen.since >= CONFIRM_MS);
        })
      : [];
  for (const m of lateDue) lateAskedAt.set(groupOf(m), now);
  const due = [...dueNow, ...lateDue];

  if (due.length > 0) {
    await syncUsage(key).catch(() => undefined);
    const groups = new Map<string, HotMatch[]>();
    for (const m of due) {
      if (!codeOf.get(Number(m.competition_id))) continue;
      const g = groupOf(m);
      groups.set(g, [...(groups.get(g) ?? []), m]);
    }
    for (const [group, ours] of groups) {
      const [code, date] = group.split(":");
      let list: BbMatch[];
      try {
        list = await bbGet<BbMatch[]>(`/v1/matches?league=${code}&date=${date}&limit=200`, key);
        out.calls += 1;
      } catch (e) {
        out.errors.push(`${group}: ${(e as Error).message}`);
        continue;
      }
      const byRef = new Map(list.map((m) => [m.id, m]));
      for (const match of ours) {
        const seen = byRef.get(match.provider_ref);
        if (!seen) continue;
        out.polled += 1;
        const twins = (match.alt_provider_refs ?? []).map((ref) => byRef.get(ref)).filter((t): t is BbMatch => Boolean(t));
        const r = await applyLive(db, key, match, seen, now, twins);
        out.goals += r.goals;
        await stampChecked(db, match.id, now);
        if (r.confirmed) out.confirmedFinals += 1;
      }
    }
  }

  // Pace the next poll against what's left of the day (late matches pace themselves).
  const stillOpen = current.filter((m) => m.status !== "finished");
  const ticksNeeded = ticksStillNeeded(
    stillOpen.map((m) => ({ group: groupOf(m), kickoff: +new Date(m.kickoff_at) })),
    now,
    endOfDay,
  );
  const urgent = dueNow.some((m) => now - +new Date(m.kickoff_at) > 75 * 60_000);
  const nextKickoff = Math.min(...stillOpen.map((m) => +new Date(m.kickoff_at)).filter((t) => t > now), Infinity);
  out.delayMs =
    dueNow.length > 0
      ? nextDelay({ usedToday: usedToday(), ticksNeeded, urgent })
      : // Nothing under way: sleep until just before the next kickoff (checked at least every 5 min).
        Math.max(30_000, Math.min(IDLE_MS, nextKickoff - LOOKAHEAD_MS - now));
  return out;
}

// The app hides a live match nobody has checked for 20 minutes (stuck-match.ts),
// so say we did: at most every 4 minutes, since each write refreshes every open app.
const STAMP_EVERY_MS = 4 * 60_000;
const stampedAt = new Map<string, number>();
async function stampChecked(db: Db, matchId: string, now: number): Promise<void> {
  if (now - (stampedAt.get(matchId) ?? 0) < STAMP_EVERY_MS) return;
  const { data, error } = await db.from("matches").update({ live_checked_at: new Date(now).toISOString() }).eq("id", matchId).eq("status", "live").select("id");
  if (!error && (data ?? []).length > 0) stampedAt.set(matchId, now);
}

const namedAt = new Map<string, number>();
async function needsNaming(db: Db, matchId: string, now: number): Promise<boolean> {
  if (now - (namedAt.get(matchId) ?? 0) < 3 * 60_000) return false;
  const { count } = await db.from("match_events").select("id", { count: "exact", head: true }).eq("match_id", matchId).eq("action", "goal").is("minute", null);
  return (count ?? 0) > 0;
}

async function applyLive(db: Db, key: string, match: HotMatch, seen: BbMatch, now: number, twins: BbMatch[] = []): Promise<{ goals: number; confirmed: boolean }> {
  const status = mapStatus(seen.status);
  const nowIso = new Date(now).toISOString();
  let goals = 0;

  if (status === "postponed" || status === "cancelled") {
    const { data: row } = await db.from("matches").select("id, status, home_score, away_score, void_seen_at, void_seen_status").eq("id", match.id).maybeSingle();
    if (row) await seenVoid(db, row as VoidRow, status, now);
    return { goals, confirmed: false };
  }

  const prev = { home: match.home_score ?? 0, away: match.away_score ?? 0 };
  const hasScore = seen.score?.home != null && seen.score?.away != null;
  const next = hasScore ? { home: seen.score!.home!, away: seen.score!.away! } : prev;

  if (status === "live" || status === "finished") {
    const events: Record<string, unknown>[] = [];
    if (match.status === "scheduled") {
      // Big Balls has no kick-off event; the scheduled time is far closer than our first poll after it.
      const ko = match.kickoff_at && +new Date(match.kickoff_at) <= now ? new Date(match.kickoff_at).toISOString() : nowIso;
      events.push({ match_id: match.id, provider_seq: 0, action: "kickoff", payload: { _eid: 0, source: "bigballs" }, occurred_at: ko });
    }
    for (const g of goalsBetween(prev, next)) {
      events.push({
        match_id: match.id,
        provider_seq: g.seq,
        action: "goal",
        participant: g.side === "home" ? 1 : 2,
        payload: { _eid: g.seq, _home: g.home, _away: g.away, _side: g.side, source: "bigballs" },
        occurred_at: nowIso,
      });
      goals += 1;
    }
    for (const n of goalsWithdrawn(prev, next)) {
      events.push({ match_id: match.id, provider_seq: 1000 + n, action: "action_discarded", payload: { _eid: n, source: "bigballs" }, occurred_at: nowIso });
    }
    if (events.length > 0) {
      // A goal given again after being taken back: its old withdrawal no longer stands.
      const regiven = events.filter((e) => e.action === "goal").map((e) => 1000 + (e.provider_seq as number));
      if (regiven.length > 0) await db.from("match_events").delete().eq("match_id", match.id).eq("action", "action_discarded").in("provider_seq", regiven);
      await db.from("match_events").upsert(events, { onConflict: "match_id,provider_seq,action", ignoreDuplicates: false });
    }
    // A goal went in: one call names the scorer (display only; never blocks the score).
    // Name each goal and give it its real minute. The provider's events can lag the score, so a goal
    // still missing its minute is re-checked on later ticks (at most every 3 minutes, within the extras budget).
    if (goals > 0 || (await needsNaming(db, match.id, now))) {
      namedAt.set(match.id, now);
      await nameGoals(db, key, match).catch(() => undefined);
    }
    const changed = next.home !== prev.home || next.away !== prev.away || match.home_score === null;
    if (changed || match.status === "scheduled") {
      await db
        .from("matches")
        .update({ home_score: next.home, away_score: next.away, status: "live", updated_at: nowIso })
        .eq("id", match.id)
        .neq("status", "finished");
    }
  }

  const decision = confirmFinal(pendingFinals.get(match.id), { status: seen.status, home: seen.score?.home ?? null, away: seen.score?.away ?? null }, now);
  if (decision.pending) pendingFinals.set(match.id, decision.pending);
  else pendingFinals.delete(match.id);
  if (!decision.confirmed) return { goals, confirmed: false };

  // The provider's twin record of this match must agree before anyone is
  // paid. Still going on the twin: wait (up to 4 h after kickoff, then trust
  // this one). A different final score: hold every room and flag it.
  const disagree = twins.find((t) => mapStatus(t.status) === "finished" && t.score?.home != null && t.score?.away != null && (t.score.home !== next.home || t.score.away !== next.away));
  const twinPending = twins.some((t) => mapStatus(t.status) === "live" || mapStatus(t.status) === "scheduled");
  if (disagree) {
    // Flag once (the poller keeps seeing it until the match leaves its window).
    const { data: flagged } = await db
      .from("matches")
      .update({ score_disputed: true, home_score: next.home, away_score: next.away, updated_at: nowIso })
      .eq("id", match.id)
      .eq("score_disputed", false)
      .select("id");
    if ((flagged ?? []).length > 0) await db.from("platform_events").insert({
      type: "MATCH_SCORE_DISPUTED",
      match_id: match.id,
      source: "worker",
      status: "failed",
      metadata: { ours: `${next.home}-${next.away}`, twin: `${disagree.score!.home}-${disagree.score!.away}`, twin_ref: disagree.id },
    });
    pendingFinals.delete(match.id);
    return { goals, confirmed: false };
  }
  if (twinPending && now - +new Date(match.kickoff_at) < 4 * 3600_000) return { goals, confirmed: false };

  pendingFinals.delete(match.id);
  await db.from("match_events").upsert(
    [{ match_id: match.id, provider_seq: 9999, action: "game_finalised", payload: { _eid: 9999, _home: next.home, _away: next.away, source: "bigballs" }, occurred_at: nowIso }],
    { onConflict: "match_id,provider_seq,action", ignoreDuplicates: false },
  );
  await db.from("matches").update({ status: "finished", home_score: next.home, away_score: next.away, updated_at: nowIso }).eq("id", match.id);
  // Full time: the final scorer list and the team statistics (display only).
  await nameGoals(db, key, match).catch(() => undefined);
  await fetchBoxScore(db, key, match).catch(() => undefined);
  return { goals, confirmed: true };
}
