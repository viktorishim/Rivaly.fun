import type { SupabaseClient } from "@supabase/supabase-js";
import { MATCH_COLUMNS, type MatchRow } from "@/lib/supabase/match-mapper";
import { ROOM_COLUMNS, ROOM_UUID_RE, type RoomRow } from "@/lib/supabase/room-mapper";
import { scoredCompetitionIds } from "@/lib/supabase/scored-competitions";
import { NEAR_AHEAD_MS, NEAR_PAST_MS } from "@/lib/match-refresh";
import { readPost, readPostsByAuthor, readThread } from "@/lib/arena/read-posts";
import type { Kind } from "@/lib/supabase/known";
import { manyIds, oneId, only, searchTerm, type CheckKey } from "./keys";

// Everything a screen reads that anyone may see. Someone signed in runs these
// with their own session, live. A signed-out visitor asks our server for the
// same thing by name (api/public) and shares one copy with everyone else.
// A load throws when it couldn't read: an error is never an empty answer.

interface Read<T> {
  key: CheckKey;
  /** What a key names (supabase/public-read.ts). */
  of: Kind | "mixed" | "fixed";
  load: (db: SupabaseClient, key: string) => Promise<T>;
  /** The oldest copy a signed-out visitor is given. */
  maxAgeMs: number;
}

type Answer = { data: unknown; error: { message: string } | null };
const rows = <T>({ data, error }: Answer): T[] => {
  if (error) throw new Error(error.message);
  return (data ?? []) as T[];
};

export interface RoomsRead {
  rooms: RoomRow[];
  matches: MatchRow[];
}

async function matchesOf(db: SupabaseClient, rooms: RoomRow[]): Promise<MatchRow[]> {
  const ids = [...new Set(rooms.map((r) => r.match_id).filter((id) => ROOM_UUID_RE.test(id)))];
  return ids.length ? rows<MatchRow>(await db.from("matches").select(MATCH_COLUMNS).in("id", ids)) : [];
}

// Which competitions have scores changes rarely, so a list re-read every few
// seconds during a match doesn't ask for it each time.
let scoredCopy: { ids: number[]; at: number } | null = null;
async function scoredIds(db: SupabaseClient): Promise<number[]> {
  const keepMs = typeof window === "undefined" ? 60_000 : 10 * 60_000;
  if (!scoredCopy || Date.now() - scoredCopy.at > keepMs) scoredCopy = { ids: await scoredCompetitionIds(db), at: Date.now() };
  return scoredCopy.ids;
}

const LIVE = 5_000;
const NORMAL = 15_000;
const SLOW = 60_000;
/** Results that only change when a room is settled. */
const SETTLED = 5 * 60_000;

const PUBLIC_ROOMS = 200;
// How much of the schedule to show: three weeks ahead (an international break;
// Create Room lists the same span), and yesterday's results still matter.
const PAST_MS = 36 * 3600_000;
const FUTURE_MS = 21 * 86_400_000;
const MATCH_LIMIT = 500; // seven football leagues + the NFL over three weeks runs past 200
const PEOPLE_LIMIT = 8;

export interface FaceRow {
  room_id: string;
  profile: { display_name: string | null; username: string | null; avatar_url: string | null } | null;
}
export interface PersonRow {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
}
export interface StakeRow {
  room_id: string;
  side: "yes" | "no";
  amount_cents: number;
  is_winner: boolean | null;
  payout_cents: number | null;
}
export interface ChatPreviewRead {
  messages: { id: string; user_id: string; body: string; author: { display_name: string; avatar_url: string | null } | null }[];
  sides: { user_id: string; side: "yes" | "no" }[];
}
export interface LineupRow {
  action: string;
  minute: number | null;
  payload: Record<string, unknown> | null;
}
type BoardRow = Record<string, unknown>;

const follows = (person: "follower" | "following") => async (db: SupabaseClient, id: string) =>
  rows<{ person: PersonRow | null }>(
    await db
      .from("follows")
      .select(`created_at, person:profiles!follows_${person}_id_fkey(id, username, display_name, avatar_url)`)
      .eq(person === "follower" ? "following_id" : "follower_id", id)
      .order("created_at", { ascending: false })
      .limit(200),
  );

export const READS = {
  /** Open and live public rooms, newest first, with their matches. */
  rooms: {
    key: only("open"),
    of: "fixed",
    maxAgeMs: LIVE,
    load: async (db): Promise<RoomsRead> => {
      const rooms = rows<RoomRow>(
        await db.from("rooms").select(ROOM_COLUMNS).eq("visibility", "public").in("status", ["open", "live"]).order("created_at", { ascending: false }).limit(PUBLIC_ROOMS),
      );
      return { rooms, matches: await matchesOf(db, rooms) };
    },
  },
  /** Rooms a profile created, and rooms they entered without creating. Only the active network's: test rooms never mix with real money. */
  "profile-rooms": {
    key: oneId,
    of: "profile",
    maxAgeMs: NORMAL,
    load: async (db, id): Promise<{ created: RoomRow[]; joined: RoomRow[]; matches: MatchRow[] }> => {
      const { data: chainId, error } = await db.rpc("active_chain_id");
      if (error) throw new Error(error.message);
      const [created, entered] = await Promise.all([
        db.from("money_rooms").select(ROOM_COLUMNS).eq("creator_id", id).order("created_at", { ascending: false }).then((r) => rows<RoomRow>(r)),
        db
          .from("entries")
          .select(`room:rooms!inner(${ROOM_COLUMNS})`)
          .eq("user_id", id)
          .eq("room.chain_id", chainId)
          .neq("room.creator_id", id)
          .then((r) => rows<{ room: RoomRow | null }>(r)),
      ]);
      const joined = entered.flatMap((r) => (r.room ? [r.room] : []));
      return { created, joined, matches: await matchesOf(db, [...created, ...joined]) };
    },
  },
  "profile-stakes": {
    key: oneId,
    of: "profile",
    maxAgeMs: NORMAL,
    load: async (db, id) => rows<StakeRow>(await db.from("entries").select("room_id, side, amount_cents, is_winner, payout_cents").eq("user_id", id)),
  },
  "rooms-by-id": {
    key: manyIds,
    of: "mixed",
    maxAgeMs: NORMAL,
    load: async (db, ids): Promise<RoomsRead> => {
      const rooms = rows<RoomRow>(await db.from("money_rooms").select(ROOM_COLUMNS).in("id", ids.split(",")));
      return { rooms, matches: await matchesOf(db, rooms) };
    },
  },
  /**
   * The schedule: "full" is every match on show, "near" only those around now.
   * Only competitions we get live scores for: a room on anything else could
   * never settle (scored-competitions.ts).
   */
  matches: {
    key: only("full", "near"),
    of: "fixed",
    maxAgeMs: LIVE,
    load: async (db, span) => {
      const now = Date.now();
      const scored = await scoredIds(db);
      if (scored.length === 0) return [] as MatchRow[];
      const [past, ahead] = span === "near" ? [NEAR_PAST_MS, NEAR_AHEAD_MS] : [PAST_MS, FUTURE_MS];
      return rows<MatchRow>(
        await db
          .from("matches")
          .select(MATCH_COLUMNS)
          .in("competition_id", scored)
          .gte("kickoff_at", new Date(now - past).toISOString())
          .lte("kickoff_at", new Date(now + ahead).toISOString())
          .order("kickoff_at", { ascending: true })
          .limit(MATCH_LIMIT),
      );
    },
  },
  "matches-by-id": {
    key: manyIds,
    of: "mixed",
    maxAgeMs: LIVE,
    load: async (db, ids) => rows<MatchRow>(await db.from("matches").select(MATCH_COLUMNS).in("id", ids.split(","))),
  },
  /** The people in each room, biggest stakes first. */
  faces: {
    key: manyIds,
    of: "mixed",
    maxAgeMs: NORMAL,
    load: async (db, key) => {
      const ids = key.split(",");
      return rows<FaceRow>(
        await db
          .from("entries")
          .select("room_id, amount_cents, profile:profiles(display_name, username, avatar_url)")
          .in("room_id", ids)
          .order("amount_cents", { ascending: false })
          .limit(ids.length * 30),
      );
    },
  },
  fees: {
    key: only("now"),
    of: "fixed",
    maxAgeMs: SLOW,
    load: async (db) => rows<{ fees_enabled: boolean; rivaly_fee_bps: number; host_fee_bps: number }>(await db.from("platform_settings").select("fees_enabled, rivaly_fee_bps, host_fee_bps").eq("id", true)),
  },
  "player-card": {
    key: oneId,
    of: "profile",
    maxAgeMs: NORMAL,
    load: async (db, id) => {
      const { data, error } = await db.rpc("player_card", { p_user: id });
      if (error) throw new Error(error.message);
      return (data ?? null) as Record<string, unknown> | null;
    },
  },
  host: {
    key: oneId,
    of: "profile",
    maxAgeMs: NORMAL,
    load: async (db, id) => rows<{ rooms_hosted: number; pot_hosted_cents: number; earnings_cents: number | null }>(await db.rpc("host_stats", { p_profile: id })),
  },
  people: {
    key: searchTerm,
    of: "mixed",
    maxAgeMs: SLOW,
    load: async (db, term) =>
      rows<Record<string, unknown>>(
        await db
          .from("profiles")
          .select("id, username, display_name, avatar_url, bio, follower_count, following_count, rooms_created_count, prediction_accuracy, total_winnings_cents, created_at")
          .or(`username.ilike.%${term}%,display_name.ilike.%${term}%`)
          .order("follower_count", { ascending: false })
          .limit(PEOPLE_LIMIT),
      ),
  },
  /** A room's latest chat lines and who is on which side. */
  "chat-preview": {
    key: oneId,
    of: "room",
    maxAgeMs: NORMAL,
    load: async (db, id): Promise<ChatPreviewRead> => {
      const [messages, sides] = await Promise.all([
        db
          .from("messages")
          .select("id, user_id, body, author:profiles!messages_user_id_fkey(display_name, avatar_url)")
          .eq("room_id", id)
          .neq("body", "")
          .order("created_at", { ascending: false })
          .limit(12)
          .then((r) => rows<ChatPreviewRead["messages"][number]>(r)),
        db.from("entries").select("user_id, side").eq("room_id", id).then((r) => rows<ChatPreviewRead["sides"][number]>(r)),
      ]);
      return { messages, sides };
    },
  },
  followers: { key: oneId, of: "profile", maxAgeMs: NORMAL, load: follows("follower") },
  following: { key: oneId, of: "profile", maxAgeMs: NORMAL, load: follows("following") },
  /** A match's latest line-up. */
  lineups: {
    key: oneId,
    of: "match",
    maxAgeMs: SLOW,
    load: async (db, id) =>
      rows<LineupRow>(await db.from("match_events").select("action, minute, payload").eq("match_id", id).eq("action", "lineups").order("occurred_at", { ascending: false }).limit(1)),
  },
  /** A shared post and its replies. */
  post: {
    key: oneId,
    of: "post",
    maxAgeMs: NORMAL,
    load: async (db, id) => {
      const [post, replies] = await Promise.all([readPost(db, id, null), readThread(db, id, null)]);
      return { post, replies };
    },
  },
  "posts-by": { key: oneId, of: "profile", maxAgeMs: NORMAL, load: (db, id) => readPostsByAuthor(db, id, false) },
  "replies-by": { key: oneId, of: "profile", maxAgeMs: NORMAL, load: (db, id) => readPostsByAuthor(db, id, true) },
  /** Home's three boards of rivals. */
  boards: {
    key: only("top"),
    of: "fixed",
    maxAgeMs: SETTLED,
    load: async (db): Promise<{ wins: BoardRow[]; streaks: BoardRow[]; earners: BoardRow[] }> => {
      const [wins, streaks, earners] = await Promise.all(["top_payouts", "top_streaks", "top_earners"].map((fn) => db.rpc(fn, { p_limit: 5 }).then((r) => rows<BoardRow>(r))));
      return { wins, streaks, earners };
    },
  },
} satisfies Record<string, Read<unknown>>;

export type ReadName = keyof typeof READS;
export type ReadResult<N extends ReadName> = Awaited<ReturnType<(typeof READS)[N]["load"]>>;
export const isReadName = (name: string): name is ReadName => Object.hasOwn(READS, name);
