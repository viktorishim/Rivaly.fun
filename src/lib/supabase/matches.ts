import { cache } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { publicRead } from "@/lib/supabase/public-read";
import { viewerId } from "@/lib/supabase/viewer";
import { ROOM_UUID_RE } from "@/lib/supabase/room-mapper";
import { mapMatchRow, MATCH_COLUMNS, type MatchRow } from "@/lib/supabase/match-mapper";
import type { Match } from "@/lib/types";

export { MATCH_COLUMNS };

async function readMatch(db: SupabaseClient, id: string): Promise<Match | null> {
  const { data, error } = await db.from("matches").select(MATCH_COLUMNS).eq("id", id).maybeSingle();
  // "Couldn't read it" isn't "not found"; an id that isn't one (22P02) is.
  if (error && error.code !== "22P02") throw new Error(error.message);
  return data ? mapMatchRow(data as MatchRow) : null;
}

const sharedMatch = publicRead("match", readMatch, { of: "match" });

/**
 * Server-only. A match from public.matches, or undefined — never a sample
 * match. Memoised per request: a page and its metadata ask for it once. Live
 * for people with an account; signed-out visitors share a copy.
 */
export const getMatchById = cache(async function getMatchById(id: string): Promise<Match | undefined> {
  if (!ROOM_UUID_RE.test(id)) return undefined;

  const key = id.toLowerCase();
  if (!(await viewerId())) return (await sharedMatch(key)) ?? undefined;
  return (await readMatch(await createClient(), key)) ?? undefined;
});
