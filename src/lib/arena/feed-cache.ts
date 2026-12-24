// The Arena feed, kept for as long as the app is open. Coming back to it shows
// what was there, where you were, at once; anything newer is fetched behind it.
// In memory only, and per person: it goes with the page.

import { ARENA_POST_FAILED, ARENA_POSTED, type FailedDetail, type PostedDetail } from "./composer-store";
import { fetchFeed, fetchRanked, newRankedSession, type FeedScope, type RankedSession } from "./data";
import type { ArenaItem } from "./model";
import { FEED_PAGE, viewKey } from "./feed-rules";

export interface FeedView {
  key: string;
  items: ArenaItem[];
  /** Ranked feeds: the session the order is pinned to. */
  session: RankedSession | null;
  /** How many ranked items the server has handed over (the next page's offset). */
  served: number;
  done: boolean;
  /** When the server last answered with a first page. */
  at: number;
}

const KEEP = 8;
const views = new Map<string, FeedView>();
const loading = new Map<string, Promise<FeedView>>();

export const cachedView = (key: string): FeedView | null => views.get(key) ?? null;

export function saveView(v: FeedView) {
  if (typeof window === "undefined") return; // the server is shared by everyone
  listen();
  views.delete(v.key);
  views.set(v.key, v);
  while (views.size > KEEP) views.delete(views.keys().next().value!);
}

/** The first page. Two askers at once (the preload and the screen) share one request. */
export function loadView(viewerId: string | null, scope: FeedScope, matchId: string | null): Promise<FeedView> {
  const key = viewKey(viewerId, scope, matchId);
  const running = loading.get(key);
  if (running) return running;
  const ranked = scope === "global" && !matchId;
  const session = ranked ? newRankedSession() : null;
  const p = (session ? fetchRanked(session, 0, FEED_PAGE) : fetchFeed({ scope, matchId, limit: FEED_PAGE }))
    .then((items): FeedView => ({ key, items, session, served: items.length, done: items.length < FEED_PAGE, at: Date.now() }))
    .finally(() => loading.delete(key));
  loading.set(key, p);
  return p;
}

/** Gets the feed ready before anyone opens it. */
export async function preloadFeed(viewerId: string) {
  if (cachedView(viewKey(viewerId, "global", null))) return;
  try {
    saveView(await loadView(viewerId, "global", null));
  } catch {
    // The Arena loads it itself when it's opened.
  }
}

/** Changes one post wherever it's kept (reacted to on its own page); null takes it out. */
export function patchCachedPost(id: string, change: (item: ArenaItem) => ArenaItem | null) {
  for (const v of views.values()) {
    if (!v.items.some((i) => i.id === id)) continue;
    views.set(v.key, { ...v, items: v.items.flatMap((i) => (i.id === id && (i.kind === "post" || i.kind === "receipt") ? (change(i) ?? []) : [i])) });
  }
}

export function cachedPost(id: string): ArenaItem | null {
  for (const v of views.values()) {
    const hit = v.items.find((i) => i.kind === "post" && i.id === id);
    if (hit) return hit;
  }
  return null;
}

// Something posted from another screen is in the feed when you get there.
let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener(ARENA_POSTED, (e) => {
    const item = (e as CustomEvent<PostedDetail>).detail.item;
    if (item.parentId) {
      patchCachedPost(item.parentId, (i) => (i.kind === "post" || i.kind === "receipt" ? { ...i, replies: i.replies + 1 } : i));
      return;
    }
    for (const v of views.values()) {
      const fits = v.key.endsWith("|global|") || (item.match && v.key.endsWith(`|${item.match.id}`));
      if (fits && !v.items.some((i) => i.id === item.id)) views.set(v.key, { ...v, items: [item, ...v.items] });
    }
  });
  window.addEventListener(ARENA_POST_FAILED, (e) => patchCachedPost((e as CustomEvent<FailedDetail>).detail.id, () => null));
}

// ── Where you were ────────────────────────────────────────────────────────

const PLACE_FOR_MS = 15 * 60_000;
interface Place {
  viewerId: string | null;
  scope: FeedScope;
  matchId: string | null;
  y: number;
  at: number;
}
let place: Place | null = null;

export function rememberPlace(p: Omit<Place, "at">) {
  place = { ...p, at: Date.now() };
}

export function lastPlace(viewerId: string | null): Place | null {
  if (!place || place.viewerId !== viewerId || Date.now() - place.at > PLACE_FOR_MS) return null;
  return cachedView(viewKey(viewerId, place.scope, place.matchId)) ? place : null;
}
