"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { readPublic } from "@/lib/public-reads/client";
import { chunks } from "@/lib/public-reads/keys";
import { mapMatchRow, type MatchRow } from "@/lib/supabase/match-mapper";
import { mapRoomRow, ROOM_UUID_RE, type RoomRow, type RoomWithTotals } from "@/lib/supabase/room-mapper";
import type { Match } from "@/lib/types";
import { useRetry } from "@/lib/use-retry";

// Real rooms, each with its real match. rooms.match_id is text (no FK — it
// predates the matches table), so a read brings both lists and they're joined
// here. Every room surface (Home, Rooms,
// Search, Profile, Wishlist) reads through this, so a card always gets a
// real match — never the mock roster's.
//
// A read that fails throws: "couldn't reach the rooms" and "there are no
// rooms" are different things, and only the second may show an empty list.

export interface RoomWithMatch {
  room: RoomWithTotals;
  match: Match;
}

function withMatches(rows: RoomRow[], matches: MatchRow[]): RoomWithMatch[] {
  const byId = new Map(matches.map((m) => [m.id, mapMatchRow(m)]));
  return rows.map(mapRoomRow).flatMap((room) => {
    const match = byId.get(room.matchId);
    return match ? [{ room, match }] : [];
  });
}

const CACHE_MS = 30_000;
let publicCache: { at: number; promise: Promise<RoomWithMatch[]> } | null = null;
// The last list that actually arrived. A screen opened again shows it at once
// (no empty flash, no wait on a slow network) while a fresh read runs behind it.
let publicLast: RoomWithMatch[] | null = null;

/**
 * Home's server-read rooms (home-data.ts), so the first paint already has
 * them. In the browser this fills an empty cache — a fresher read already
 * there wins — and the mount still refreshes it as usual (the cache window
 * isn't set, so it re-reads). On the server it does nothing: a module
 * variable there outlives the request, so one page's rooms would leak into
 * the next page rendered (a hydration mismatch). The server render gets them
 * from PublicRoomsSeed instead, scoped to that render.
 */
export function seedPublicRooms(items: RoomWithMatch[]) {
  if (typeof window !== "undefined" && publicLast === null) publicLast = items;
}

/** The current render's server-read rooms (Home provides it). */
export const PublicRoomsSeed = createContext<RoomWithMatch[] | null>(null);

/** The browser's last list; never the server's, which belongs to no one request. */
function lastList(): RoomWithMatch[] | null {
  return typeof window === "undefined" ? null : publicLast;
}

/** Open and live public rooms, newest first. Cached briefly so a page with several room sections makes one read. */
export function fetchPublicRooms(): Promise<RoomWithMatch[]> {
  if (publicCache && Date.now() - publicCache.at < CACHE_MS) return publicCache.promise;
  const promise = (async () => {
    const read = await readPublic("rooms", "open");
    const rows = withMatches(read.rooms, read.matches);
    publicLast = rows;
    return rows;
  })().catch((e) => {
    publicCache = null; // don't keep serving a failure for the cache window
    throw e;
  });
  publicCache = { at: Date.now(), promise };
  return promise;
}

/** Rooms a profile created, and rooms they entered without creating. Only the active network's: test rooms never mix with real money. */
export async function fetchRoomsForProfile(profileId: string): Promise<{ created: RoomWithMatch[]; joined: RoomWithMatch[] }> {
  if (!ROOM_UUID_RE.test(profileId)) return { created: [], joined: [] };
  const read = await readPublic("profile-rooms", profileId);
  return { created: withMatches(read.created, read.matches), joined: withMatches(read.joined, read.matches) };
}

/** Specific rooms by id (bookmarks), in the order asked for. */
export async function fetchRoomsByIds(ids: string[]): Promise<RoomWithMatch[]> {
  const real = ids.filter((id) => ROOM_UUID_RE.test(id));
  if (real.length === 0) return [];
  const reads = await Promise.all(chunks(real).map((some) => readPublic("rooms-by-id", some.join(","))));
  const items = reads.flatMap((r) => withMatches(r.rooms, r.matches));
  return real.flatMap((id) => items.filter((i) => i.room.id === id.toLowerCase()));
}

/**
 * Open and live public rooms. `failed` is only for a screen with nothing to
 * show: a failed refresh keeps the rooms already there and tries again itself.
 */
export function usePublicRooms(): { items: RoomWithMatch[]; isLoading: boolean; failed: boolean; retry: () => void } {
  const seed = useContext(PublicRoomsSeed);
  const [items, setItems] = useState<RoomWithMatch[]>(() => lastList() ?? seed ?? []);
  const [isLoading, setIsLoading] = useState(() => (lastList() ?? seed) === null);
  const [failed, setFailed] = useState(false);
  const { attempt, retry } = useRetry(failed);
  useEffect(() => {
    let cancelled = false;
    fetchPublicRooms().then(
      (rows) => {
        if (cancelled) return;
        setItems(rows);
        setFailed(false);
        setIsLoading(false);
      },
      () => {
        if (cancelled) return;
        setFailed(true);
        setIsLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);
  return { items, isLoading, failed: failed && items.length === 0, retry };
}

/**
 * The honest "heat" ordering: most rivals in, then the biggest pool, then
 * the newest. No momentum-per-hour number — that was a seeded stand-in on
 * the mock roster, and there's no join-timestamp series to derive it from.
 */
export function byHeat(a: RoomWithMatch, b: RoomWithMatch): number {
  return (
    b.room.participantCount - a.room.participantCount ||
    b.room.poolTotalCents - a.room.poolTotalCents ||
    +new Date(b.room.createdAt) - +new Date(a.room.createdAt)
  );
}

/** Rooms whose call, teams or competition contain the (lower-cased) query. */
export function searchRooms(items: RoomWithMatch[], q: string): RoomWithMatch[] {
  if (!q) return [];
  return items.filter(
    ({ room, match }) =>
      room.prediction.toLowerCase().includes(q) ||
      match.homeTeam.toLowerCase().includes(q) ||
      match.awayTeam.toLowerCase().includes(q) ||
      match.competition.toLowerCase().includes(q),
  );
}
