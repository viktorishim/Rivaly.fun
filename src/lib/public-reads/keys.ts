// What a public read may be asked for. Every key is checked and written one
// way, so the same question always finds the same shared copy and nothing
// else can be asked.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type CheckKey = (raw: string) => string | null;

export const only =
  (...allowed: string[]): CheckKey =>
  (raw) =>
    allowed.includes(raw) ? raw : null;

export const oneId: CheckKey = (raw) => {
  const id = raw.toLowerCase();
  return UUID.test(id) ? id : null;
};

/** How many ids one read may carry; callers with more ask in batches (chunks). */
export const MAX_IDS = 50;

export const manyIds: CheckKey = (raw) => {
  if (raw.length > MAX_IDS * 37) return null;
  const ids = [...new Set(raw.toLowerCase().split(","))].sort();
  return ids.length <= MAX_IDS && ids.every((id) => UUID.test(id)) ? ids.join(",") : null;
};

export function chunks<T>(items: T[], size = MAX_IDS): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}

/** `%` and `_` are wildcards in ILIKE, and `,()` would break the or() filter. */
const likeSafe = (q: string) => q.replace(/[%_,()\\."]/g, " ").trim();

/** A name being typed into search: "@Warren" finds warren. Null when there's too little to search for. */
export const searchTerm: CheckKey = (raw) => {
  const term = likeSafe(raw.toLowerCase()).replace(/^@+/, "").trim();
  return term.length >= 2 && term.length <= 40 ? term : null;
};
