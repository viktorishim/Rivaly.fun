"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { readPublic } from "@/lib/public-reads/client";
import { mapMatchRow } from "@/lib/supabase/match-mapper";
import { useRetry } from "@/lib/use-retry";
import { isStuckMatch } from "@/lib/stuck-match";
import { freshest, hearMatch, heardMatch, matchFromMessage } from "@/lib/live-match";
import { mergeNearby, NEAR_AHEAD_MS, NEAR_PAST_MS } from "@/lib/match-refresh";
import type { Match } from "@/lib/types";

// Fixtures and scores aren't secret, so every visitor may read them
// (public-reads/reads.ts decides how much of the schedule is on show). Writes are
// service-role only, so nothing here can be spoofed by a client.

const PAST_HOURS = 36;
const FUTURE_DAYS = 21;

// Live first, then whatever kicks off soonest — the order someone browsing
// actually wants, rather than raw chronology.
function forDisplay(a: Match, b: Match): number {
  const liveA = a.status === "live" ? 0 : 1;
  const liveB = b.status === "live" ? 0 : 1;
  if (liveA !== liveB) return liveA - liveB;
  return +new Date(a.kickoffAt) - +new Date(b.kickoffAt);
}

export interface RealMatches {
  matches: Match[];
  /** False until the first read has landed. */
  isReal: boolean;
  isLoading: boolean;
  /** Couldn't be read, and there's nothing from before to show. It keeps trying. */
  failed: boolean;
  retry: () => void;
}

// One shared cache for the fixtures, so Create Room (and anything else that
// lists matches) opens with them already there instead of a loading state:
// preloadMatches() fills it in the background before anyone taps (see
// app-preloader.tsx), and every hook instance reads and refreshes it.
const FRESH_MS = 60_000;
// The three-week list is read in full at most this often; between those reads
// only the matches around now are (match-refresh.ts).
const FULL_MS = 10 * 60_000;
let cache: { rows: Match[]; at: number; fullAt: number } | null = null;
let pending: Promise<Match[]> | null = null;

async function fetchMatches(span: "near" | "full"): Promise<Match[]> {
  return (await readPublic("matches", span)).map(mapMatchRow);
}

/** The list with anything heard live since it was read. */
const withHeard = (rows: Match[]) => rows.map((m) => freshest(m, heardMatch(m.id)));

/**
 * Home's server-read matches (home-data.ts), so the first paint has them.
 * Marked stale (at: 0), so the mount still refreshes them in the background.
 * Browser only: on the server a module variable outlives the request, so
 * Home's matches would show up in the next page rendered (a hydration
 * mismatch). The server render gets them from MatchesSeed instead.
 */
export function seedMatches(rows: Match[]) {
  if (typeof window !== "undefined" && cache === null) cache = { rows, at: 0, fullAt: 0 };
}

/** The current render's server-read matches (Home provides it). */
export const MatchesSeed = createContext<Match[] | null>(null);

/** The browser's shared cache; never the server's, which belongs to no one request. */
function cachedRows(): Match[] | null {
  return typeof window === "undefined" ? null : (cache?.rows ?? null);
}

/** Fetch into the shared cache (deduplicated). `force` ignores freshness. */
export function preloadMatches(force = false): Promise<Match[]> {
  if (!force && cache && Date.now() - cache.at < FRESH_MS) return Promise.resolve(cache.rows);
  if (pending) return pending;
  const now = Date.now();
  const have = cache && now - cache.fullAt < FULL_MS ? cache : null;
  const from = now - (have ? NEAR_PAST_MS : PAST_HOURS * 3600_000);
  const to = now + (have ? NEAR_AHEAD_MS : FUTURE_DAYS * 86_400_000);
  pending = fetchMatches(have ? "near" : "full")
    .then((read) => {
      const rows = withHeard(have ? mergeNearby(have.rows, read, from, to) : read);
      cache = { rows, at: Date.now(), fullAt: have ? have.fullAt : now };
      return rows;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

// Live scores: ONE realtime channel for the whole app however many screens
// read fixtures. Each message carries the match, so a score is shown straight
// from it (live-match.ts); a burst is drawn once. The list itself is read
// again at most once a minute behind that, which picks up new fixtures.
const DRAW_MS = 250;
const RELOAD_GAP_MS = 60_000;
const listeners = new Set<() => void>();
let liveChannel: { remove: () => void } | null = null;
let drawTimer: ReturnType<typeof setTimeout> | null = null;
let reloadTimer: ReturnType<typeof setTimeout> | null = null;
let lastReload = 0;

const tell = () => listeners.forEach((l) => l());

function scheduleReload(gap = RELOAD_GAP_MS) {
  if (reloadTimer) return;
  reloadTimer = setTimeout(() => {
    reloadTimer = null;
    lastReload = Date.now();
    if (listeners.size === 0) return;
    void preloadMatches(true)
      .then(tell)
      .catch(() => undefined);
  }, Math.max(0, lastReload + gap - Date.now()));
}

function hear(message: { new: unknown }) {
  const match = matchFromMessage(message.new);
  if (match) {
    hearMatch(match);
    if (cache?.rows.some((m) => m.id === match.id)) {
      cache = { ...cache, rows: withHeard(cache.rows) };
      drawTimer ??= setTimeout(() => {
        drawTimer = null;
        tell();
      }, DRAW_MS);
    }
  }
  scheduleReload();
}

function subscribeLive(listener: () => void): () => void {
  listeners.add(listener);
  if (!liveChannel) {
    const supabase = createClient();
    let dropped = false;
    // A fresh name each time: the client hands back the SAME channel for a
    // repeated name, and one still closing can't take a new listener.
    const channel = supabase
      .channel(`matches-live:${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "matches" }, hear)
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          if (dropped) scheduleReload(5_000); // whatever changed while the line was down
          dropped = false;
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          dropped = true;
        }
      });
    liveChannel = { remove: () => void supabase.removeChannel(channel) };
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && liveChannel) {
      liveChannel.remove();
      liveChannel = null;
    }
  };
}

/**
 * Real fixtures and scores. No fixtures means an empty list — never sample
 * matches. Matches whose feed has stopped are left out (stuck-match.ts),
 * re-checked every minute: a stopped feed sends no update to react to.
 */
export function useRealMatches(): RealMatches {
  // Start from the shared cache (or this render's seed) — no loading flash.
  const seed = useContext(MatchesSeed);
  const [rows, setRows] = useState<Match[] | null>(() => cachedRows() ?? seed);
  const [isLoading, setIsLoading] = useState(() => (cachedRows() ?? seed) === null);

  const [failed, setFailed] = useState(false);
  const { attempt, retry } = useRetry(failed);

  const load = useCallback(async (force = false) => {
    try {
      setRows(await preloadMatches(force));
      setFailed(false);
    } catch {
      setFailed(true); // keep what we have, and try again (useRetry)
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Refresh on mount (instant if the preloader already filled the cache).
  // Deferred a tick: setState must not run synchronously in an effect body.
  useEffect(() => {
    const t = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(t);
  }, [load, attempt]);

  // Live updates. The ingester writes one row per change and Supabase fans it
  // out to the app's one shared channel (subscribeLive), which tells
  // every mounted reader.
  useEffect(() => subscribeLive(() => setRows(cache?.rows ?? null)), []);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  return useMemo(
    () => ({ matches: (rows ?? []).filter((m) => !isStuckMatch(m, now)).sort(forDisplay), isReal: rows !== null, isLoading: rows === null && isLoading, failed: rows === null && failed, retry }),
    [rows, isLoading, now, failed, retry],
  );
}
