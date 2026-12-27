// Downloads that a weak or changing connection can cut short.

/** The waits between tries. Four tries in all, about twelve seconds of waiting. */
export const RETRY_WAITS_MS = [1_000, 3_000, 8_000];

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs `load` until it works, waiting a little longer after each failure.
 * Rejects with the last error once the tries run out, or straight away when
 * `stopped` says nobody is waiting for it any more.
 */
export async function keepTrying<T>(
  load: () => Promise<T>,
  { waits = RETRY_WAITS_MS, stopped = () => false }: { waits?: readonly number[]; stopped?: () => boolean } = {},
): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await load();
    } catch (error) {
      if (i >= waits.length || stopped()) throw error;
      await pause(waits[i]);
      if (stopped()) throw error;
    }
  }
}
