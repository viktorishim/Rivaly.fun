// Looks after a source that can only do so much at once. Only so many reads
// run at a time, and after several failures in a row it is left alone for a
// moment, then tried with one read before the rest follow. Callers keep their
// last good copy, so a refusal here is rarely seen by anyone.

export class Resting extends Error {
  constructor() {
    super("the source is busy; try again in a moment");
  }
}

export interface GateOptions {
  /** Reads running at the same time on this server. */
  most: number;
  /** Failures in a row before it is left alone. */
  restAfter: number;
  restMs: number;
}

export function readGate({ most, restAfter, restMs }: GateOptions, now: () => number = Date.now) {
  let running = 0;
  let failures = 0;
  let restUntil = 0;
  let trying = false;

  return async function through<T extends { status: number }>(read: () => Promise<T>): Promise<T> {
    const recovering = failures >= restAfter;
    if (running >= most || (recovering && (trying || now() < restUntil))) throw new Resting();
    if (recovering) trying = true;
    running += 1;
    try {
      const answer = await read();
      if (answer.status >= 500) fail();
      else failures = 0;
      return answer;
    } catch (e) {
      fail();
      throw e;
    } finally {
      running -= 1;
      if (recovering) trying = false;
    }
  };

  function fail() {
    failures += 1;
    if (failures >= restAfter) restUntil = now() + restMs;
  }
}
