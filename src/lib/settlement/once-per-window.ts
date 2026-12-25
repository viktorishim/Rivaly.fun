// Lets one caller per key through in each window of time, across servers.
// `claim` gives every server the same answer: the first token offered.

export interface OncePerWindow {
  windowMs: number;
  claim: (key: string, window: number, mine: string) => Promise<string>;
  now?: () => number;
  keep?: number;
}

export function oncePerWindow({ windowMs, claim, now = Date.now, keep = 500 }: OncePerWindow): (key: string) => Promise<boolean> {
  const seen = new Map<string, number>();
  return async (key) => {
    const window = Math.floor(now() / windowMs);
    if (seen.get(key) === window) return false;
    seen.delete(key);
    if (seen.size >= keep) seen.delete(seen.keys().next().value!);
    seen.set(key, window);
    const mine = crypto.randomUUID();
    return (await claim(key, window, mine)) === mine;
  };
}
