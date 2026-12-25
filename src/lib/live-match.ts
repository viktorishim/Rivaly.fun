import { mapMatchRow, type MatchRow } from "./supabase/match-mapper.ts";
import type { Match } from "./types.ts";

// The database's live message carries the whole match, so a new score is
// shown from the message itself, the moment it arrives, for everyone. Reads
// can be a few seconds behind it; freshest() keeps an older copy from putting
// an old score back.

const pushed = new Map<string, Match>();
const listeners = new Set<() => void>();

/** A live message as a match, or null when it doesn't carry one (a deleted row, or a message cut short). */
export function matchFromMessage(raw: unknown): Match | null {
  const row = raw as Partial<MatchRow> | null | undefined;
  if (!row?.id || !row.status || !row.kickoff_at || !row.home_team || !row.away_team || !row.updated_at) return null;
  const match = mapMatchRow(row as MatchRow);
  // Postgres leaves a large unchanged value out of the message: "not told", not "none".
  if (!("box_score" in row)) match.boxScore = undefined;
  return match;
}

const time = (iso: string | null | undefined) => (iso ? +new Date(iso) : 0);

/** The newer of a match as read and the same match as last heard. */
export function freshest(read: Match, heard: Match | undefined): Match {
  if (!heard || heard.id !== read.id) return read;
  const changed = time(heard.updatedAt) - time(read.updatedAt);
  if (changed < 0 || (changed === 0 && time(heard.liveCheckedAt) <= time(read.liveCheckedAt))) return read;
  return heard.boxScore === undefined ? { ...heard, boxScore: read.boxScore } : heard;
}

/** Keep a match heard live, and tell the screens showing it. */
export function hearMatch(match: Match) {
  const was = pushed.get(match.id);
  pushed.set(match.id, was ? { ...match, boxScore: match.boxScore === undefined ? was.boxScore : match.boxScore } : match);
  listeners.forEach((l) => l());
}

export const heardMatch = (id: string): Match | undefined => pushed.get(id);

export function onHeard(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
