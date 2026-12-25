// Signing a prepared stake, with one automatic second try when the wallet's
// signing page never opened or never answered. Dynamic's wallet signs inside a
// hidden page it loads on demand; on a busy computer that page can miss its
// time limit (two tries of 20s), or load and then be too starved to answer a
// question within 5s (asked twice). Dynamic doubles the loading limit after a
// failure, and a busy spell passes, so asking again can work where the first
// ask didn't.
//
// The second try happens only if the page failed that way and no signature came
// back, so there is nothing signed to send twice. It signs a freshly prepared
// stake: the first one has aged by then, and the room may have locked.
// Pure: everything that touches the network or the wallet is passed in.

import type { SignTypedData } from "../chain/sign-stake.ts";

/** Dynamic's "the signing page didn't load" and "didn't answer" errors, as describeWalletError words them. */
export function isSigningPageFailure(message: string): boolean {
  return /failed to load iframe|iframe load timeout|iframe failed to load|no handlers were registered for message/i.test(message);
}

// How long the wallet gets to sign. No prompt is shown (Dynamic's confirm
// screen is off), so a healthy wallet answers in seconds. The first limit
// covers Dynamic's two 20s tries; the second covers its two 40s ones, and
// stays inside the 2 minutes a prepared stake lives.
export const FIRST_SIGN_LIMIT_MS = 60_000;
export const SECOND_SIGN_LIMIT_MS = 100_000;

type Ok<R> = Extract<R, { ok: true }>;
type Failed<R> = Extract<R, { ok: false }>;

export async function signWithRetry<R extends { ok: boolean }, S>(o: {
  prep: Ok<R>;
  /** Signs one prepared stake; rejects if it fails or passes `limitMs`. */
  sign: (prep: Ok<R>, wallet: SignTypedData, limitMs: number) => Promise<S>;
  wallet: SignTypedData;
  prepareAgain: () => Promise<R>;
  isPageFailure: (e: unknown) => boolean;
  /** The first try failed and a second is starting. */
  onRetry?: (e: unknown) => void;
}): Promise<{ ok: true; prep: Ok<R>; sigs: S } | Failed<R>> {
  let signed = 0;
  const counted: SignTypedData = async (data) => {
    const sig = await o.wallet(data);
    signed++;
    return sig;
  };
  try {
    return { ok: true, prep: o.prep, sigs: await o.sign(o.prep, counted, FIRST_SIGN_LIMIT_MS) };
  } catch (e) {
    if (signed > 0 || !o.isPageFailure(e)) throw e;
    o.onRetry?.(e);
  }
  const again = await o.prepareAgain();
  if (!again.ok) return again as Failed<R>;
  const prep = again as Ok<R>;
  return { ok: true, prep, sigs: await o.sign(prep, o.wallet, SECOND_SIGN_LIMIT_MS) };
}
