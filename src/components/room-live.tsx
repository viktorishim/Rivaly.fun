"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { hearMatch, matchFromMessage } from "@/lib/live-match";
import { createClient } from "@/lib/supabase/client";

/** Long enough for one event's writes to land together. */
const SETTLE_MS = 250;
/** Signed-out visitors share a copy up to a few seconds old: long enough for it to be replaced. */
const SHARED_COPY_MS = 7_500;
/** Between two redraws in a busy spell. */
const APART_MS = 3_000;

// Keeps an unfinished room live over Supabase Realtime — no polling. The
// page re-renders from the server only when Postgres says something actually
// changed: the room row (pool, split, stakes locked, result claimed, paid
// out), a new entry (a rival joined), or the match (score, status). Bursts
// (a goal + its stat updates) collapse into one re-render: the first change
// shows at once, and in a busy spell at most one every few seconds. After a
// lost connection, or a while in the background, it catches up once. One timer
// covers kickoff itself, since "stakes locked" happens at a time, not on a write.
//
// `shared`: signed-out visitors see a shared copy, so a change is drawn once
// right away and once more when that copy has surely been replaced.
//
// `renderedAt` is when the server drew this page. Tabs are kept for 30s
// (staleTimes in next.config.ts) so going back is instant; a room shown from
// that cache catches up with one quiet refresh behind it.
export function RoomLive({ roomId, matchId, kickoffAt, renderedAt, shared = false }: { roomId: string; matchId: string; kickoffAt: string; renderedAt: number; shared?: boolean }) {
  const router = useRouter();
  const pending = useRef<number | undefined>(undefined);
  const again = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (Date.now() - renderedAt > 3000) router.refresh();
  }, [renderedAt, router]);

  useEffect(() => {
    let lastRun = 0;
    let missed = false;
    let dropped = false;
    const run = () => {
      pending.current = undefined;
      if (document.visibilityState !== "visible" || !navigator.onLine) {
        missed = true; // drawn once when you're back, not over and over unseen
        return;
      }
      missed = false;
      lastRun = Date.now();
      router.refresh();
    };
    const refresh = () => {
      if (shared) {
        window.clearTimeout(again.current);
        again.current = window.setTimeout(run, SHARED_COPY_MS);
      }
      if (pending.current !== undefined) return; // one is on its way and will include this
      pending.current = window.setTimeout(run, Math.max(SETTLE_MS, APART_MS - (Date.now() - lastRun)));
    };
    const back = () => {
      if (document.visibilityState === "visible" && missed) refresh();
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("online", back);
    const supabase = createClient();
    const channel = supabase
      .channel(`room-live-${roomId}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "rooms", filter: `id=eq.${roomId}` }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "entries", filter: `room_id=eq.${roomId}` }, refresh)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "matches", filter: `id=eq.${matchId}` }, (message) => {
        const match = matchFromMessage(message.new);
        if (match) hearMatch(match); // the score shows now; the rest of the page follows
        refresh();
      })
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          if (dropped) refresh(); // whatever changed while the line was down
          dropped = false;
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          dropped = true;
        }
      });

    const untilKickoff = +new Date(kickoffAt) - Date.now();
    const kickoffTimer = untilKickoff > 0 && untilKickoff < 2 ** 31 - 1 ? window.setTimeout(refresh, untilKickoff + 1000) : undefined;

    return () => {
      window.clearTimeout(pending.current);
      pending.current = undefined;
      window.clearTimeout(again.current);
      window.clearTimeout(kickoffTimer);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("online", back);
      supabase.removeChannel(channel);
    };
  }, [roomId, matchId, kickoffAt, shared, router]);

  return null;
}
