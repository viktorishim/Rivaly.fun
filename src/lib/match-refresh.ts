// While a match is live the score list is re-read every few seconds. Only the
// matches around now can change that fast, so only those are read again and
// put back into the full list.

export const NEAR_PAST_MS = 36 * 3600_000;
export const NEAR_AHEAD_MS = 6 * 3600_000;

/** `near` replaces every match in `rows` that kicks off between `from` and `to`; the rest stay as they were. */
export function mergeNearby<T extends { id: string; kickoffAt: string }>(rows: T[], near: T[], from: number, to: number): T[] {
  const fresh = new Set(near.map((m) => m.id));
  const kept = rows.filter((m) => {
    const at = +new Date(m.kickoffAt);
    return !fresh.has(m.id) && (at < from || at > to);
  });
  return [...kept, ...near].sort((a, b) => +new Date(a.kickoffAt) - +new Date(b.kickoffAt));
}
