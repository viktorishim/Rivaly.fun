// When the Arena feed asks for more. Pure, so it's tested (feed-rules.test.ts).

export const FEED_PAGE = 20;

export const viewKey = (viewerId: string | null, scope: string, matchId: string | null) => `${viewerId ?? ""}|${scope}|${matchId ?? ""}`;

const STILL_FRESH_MS = 30_000;
const NEW_MIX_MS = 2 * 60_000;
/** Within this much of the top, nobody loses their place when the list changes. */
const AT_TOP_PX = 120;

/**
 * A feed shown from memory: leave it, look for anything new behind it (it waits
 * behind the "new" button), or swap in a new first page. Only swap at the top.
 */
export function onReturn(ageMs: number, scrollY: number): "leave" | "look" | "replace" {
  if (ageMs < STILL_FRESH_MS) return "leave";
  return ageMs > NEW_MIX_MS && scrollY < AT_TOP_PX ? "replace" : "look";
}

export const canReplace = (scrollY: number) => scrollY < AT_TOP_PX;

const FIRST_LOOK_MS = 1_200;
const BETWEEN_LOOKS_MS = 10_000;

/** How long after something lands to look: straight away once, then at most every 10 seconds in a busy spell. */
export function lookDelay(sinceLastLookMs: number): number {
  return Math.max(FIRST_LOOK_MS, BETWEEN_LOOKS_MS - sinceLastLookMs);
}
