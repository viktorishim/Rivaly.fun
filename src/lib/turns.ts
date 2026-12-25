// A small number of turns in each stretch of time, shared by every server.
// Asking for something we have no record of costs a turn, so made-up requests
// can only cause so many reads however many servers are running.
//
// `claim` gives every server the same answer: the first key offered for that
// place. Two people asking for the same thing share one turn.

export type Claim = (place: number, slot: number, key: string) => Promise<string>;

export interface TurnOptions {
  /** Turns in each stretch of time, across all servers. */
  places: number;
  slotMs: number;
  /** Requests this server considers in each stretch of time. */
  here: number;
}

/** Different places for the same key, so two keys rarely want all the same ones. */
export function placeOf(key: string, nth: number, places: number): number {
  let h = 2166136261 ^ Math.imul(nth + 1, 0x9e3779b1);
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  return (Math.imul(h, 0x85ebca6b) >>> 0) % places;
}

const TRIES = 3;

export function sharedTurns(claim: Claim, { places, slotMs, here }: TurnOptions, now: () => number = Date.now): (key: string) => Promise<boolean> {
  let slot = -1;
  let asked = 0;
  return async (key) => {
    const current = Math.floor(now() / slotMs);
    if (current !== slot) {
      slot = current;
      asked = 0;
    }
    asked += 1;
    if (asked > here) return false;
    for (let nth = 0; nth < TRIES; nth++) if ((await claim(placeOf(key, nth, places), current, key)) === key) return true;
    return false;
  };
}
