/** Says yes at most `max` times per `perMs` on this server. */
export function allowance(max: number, perMs: number, now: () => number = Date.now): () => boolean {
  let start = 0;
  let used = 0;
  return () => {
    if (now() - start >= perMs) {
      start = now();
      used = 0;
    }
    used += 1;
    return used <= max;
  };
}
