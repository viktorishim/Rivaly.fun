// One read, shared by everyone asking for it at the same moment.
//
// A public page's data is the same for every visitor, so however many people
// open it, a server reads it once per window. When the read fails, the last
// good copy keeps being served and the source is left alone for a short pause
// before the next try: a busy moment never turns into a pile of requests on a
// database that is already struggling.

export interface SharedReadOptions {
  /** How long a copy is served before it's read again. */
  freshMs: number;
  /** How long to leave the source alone after a failed read. */
  retryMs: number;
  /** With an older copy in hand, the longest anyone waits for a newer one. */
  waitMs?: number;
}

export function sharedRead<T>(load: () => Promise<T>, { freshMs, retryMs, waitMs = 1_500 }: SharedReadOptions, now: () => number = Date.now): () => Promise<T> {
  let saved: { value: T } | null = null;
  let nextAt = 0;
  let failure: unknown = null;
  let running: Promise<T> | null = null;

  const start = (): Promise<T> => {
    const run = (async () => {
      try {
        const value = await load();
        saved = { value };
        failure = null;
        nextAt = now() + freshMs;
        return value;
      } catch (e) {
        failure = e ?? new Error("read failed");
        nextAt = now() + retryMs;
        if (saved) return saved.value;
        throw e;
      } finally {
        running = null;
      }
    })();
    return run;
  };

  return async () => {
    if (running) return saved ? saved.value : running;
    if (now() < nextAt) {
      if (saved) return saved.value;
      if (failure) throw failure;
    }
    const run = start();
    running = run;
    if (!saved) return run;
    const older = saved.value;
    run.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(older), waitMs);
    });
    return Promise.race([run, waited]).finally(() => clearTimeout(timer));
  };
}
