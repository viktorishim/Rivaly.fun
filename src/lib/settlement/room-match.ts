// A room and its match, in two reads: rooms.match_id is plain text with no
// foreign key, so the database can't join them in one.

import type { SupabaseClient } from "@supabase/supabase-js";

export interface RoomMatch {
  id: string;
  prediction: string;
  status: string;
  resolvedOutcome: string | null;
  people: number;
  match: {
    id: string;
    home_team: string;
    away_team: string;
    home_score: number | null;
    away_score: number | null;
    status: string;
    kickoff_at: string;
  } | null;
}

type Db = Pick<SupabaseClient, "from">;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Rooms by id or status, each with its match (null when it has none). Throws if either read fails. */
export async function roomsWithMatches(db: Db, by: { id: string } | { statuses: string[] }, limit = 100): Promise<RoomMatch[]> {
  const q = db.from("rooms").select("id, prediction, status, resolved_outcome, participant_count, match_id");
  const { data: rooms, error } = await ("id" in by ? q.eq("id", by.id) : q.in("status", by.statuses)).limit(limit);
  if (error) throw new Error(`rooms: ${error.message}`);
  const ids = [...new Set((rooms ?? []).map((r) => r.match_id as string).filter((id) => UUID.test(id ?? "")))];
  const matches = new Map<string, NonNullable<RoomMatch["match"]>>();
  if (ids.length) {
    const { data, error: matchError } = await db.from("matches").select("id, home_team, away_team, home_score, away_score, status, kickoff_at").in("id", ids);
    if (matchError) throw new Error(`matches: ${matchError.message}`);
    for (const m of (data ?? []) as NonNullable<RoomMatch["match"]>[]) matches.set(m.id, m);
  }
  return (rooms ?? []).map((r) => ({
    id: r.id as string,
    prediction: r.prediction as string,
    status: r.status as string,
    resolvedOutcome: (r.resolved_outcome as string | null) ?? null,
    people: (r.participant_count as number) ?? 0,
    match: matches.get(r.match_id as string) ?? null,
  }));
}
