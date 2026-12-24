"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const FIRST_WAIT_MS = 3_000;
const LONGEST_WAIT_MS = 30_000;

/** How long to wait before trying a failed read again: 3s, 6s, 12s… up to 30s. */
export const retryWait = (attempt: number) => Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** attempt);

/**
 * Tries a failed read again by itself: after a short, growing wait, and the
 * moment the phone is back online. `attempt` changes with each try, so it goes
 * in the reading effect's dependencies; `retry` is for the button.
 */
export function useRetry(failed: boolean): { attempt: number; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const inARow = useRef(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!failed) {
      inARow.current = 0;
      return;
    }
    const t = window.setTimeout(() => {
      inARow.current += 1;
      retry();
    }, retryWait(inARow.current));
    window.addEventListener("online", retry);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("online", retry);
    };
  }, [failed, attempt, retry]);

  return { attempt, retry };
}
