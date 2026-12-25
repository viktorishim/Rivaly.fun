// One copy of a public thing (a room, a match, a profile), shared by every
// signed-out visitor on every server.
//
// Three layers, each stopping repeats the next would see:
//   1. this server: people asking at the same moment share one read;
//   2. the shared store: servers use each other's copy;
//   3. the source, read by whoever finds the copy too old.
//
// The shared store hands out an old copy while it fetches a new one behind it.
// That is right on a busy page and wrong on a quiet one, where the "old" copy
// could be hours old. So a copy carries the time it was read: past maxAgeMs it
// is only a fallback, and a new one is read first.

import { sharedRead } from "./shared-read.ts";

export interface Copy<T> {
  at: number;
  value: T;
}

export interface CopyOptions {
  /** The oldest copy anyone is shown while the source answers. */
  maxAgeMs: number;
  /** How long this server reuses a copy without asking the shared store. */
  localMs: number;
  /** How long this server leaves the source alone after a failed read. */
  retryMs: number;
}

export interface CopyStore<T> {
  /** The shared copy, possibly old; reads the source if there is none. */
  any: (key: string) => Promise<Copy<T>>;
  /** The copy for one time slot; reads the source if that slot has none yet. */
  slot: (key: string, slot: number) => Promise<Copy<T>>;
}

const KEEP = 300;
const BUDGET_MS = 10_000;
const BUDGET = 150;

export class TooBusy extends Error {
  constructor() {
    super("too many different pages asked for at once");
  }
}

/**
 * `newKeys`: how many things it hasn't seen lately one server looks up per ten
 * seconds. `may`: whether a key may be read at all right now (supabase/known.ts).
 * Together they keep made-up ids from becoming a flood of reads.
 */
export function publicCopies<T>(store: CopyStore<T>, { maxAgeMs, localMs, retryMs }: CopyOptions, { now = Date.now, keep = KEEP, newKeys = BUDGET, may }: { now?: () => number; keep?: number; newKeys?: number; may?: (key: string) => Promise<boolean> } = {}) {
  const readers = new Map<string, () => Promise<Copy<T>>>();
  let windowStart = 0;
  let opened = 0;

  const load = async (key: string): Promise<Copy<T>> => {
    if (may && !(await may(key))) throw new TooBusy();
    const copy = await store.any(key);
    if (now() - copy.at <= maxAgeMs) return copy;
    try {
      return await store.slot(key, Math.floor(now() / maxAgeMs));
    } catch {
      return copy;
    }
  };

  return async (key: string): Promise<T> => {
    let read = readers.get(key);
    if (read) {
      readers.delete(key); // back to the end: the least recently asked for goes first
    } else {
      if (now() - windowStart >= BUDGET_MS) {
        windowStart = now();
        opened = 0;
      }
      opened += 1;
      if (opened > newKeys) throw new TooBusy();
      if (readers.size >= keep) readers.delete(readers.keys().next().value!);
      read = sharedRead(() => load(key), { freshMs: localMs, retryMs }, now);
    }
    readers.set(key, read);
    return (await read()).value;
  };
}
