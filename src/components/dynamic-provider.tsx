"use client";

import { useEffect, useState, type ComponentType } from "react";
import { markDynamicFailed, requestDynamic, useDynamicState } from "@/lib/wallet/dynamic-bridge";
import { useAuthModalState } from "@/lib/auth-modal-store";
import { signOutPending } from "@/lib/sign-out-state";
import { connectionSpeed } from "@/lib/connection";
import { keepTrying } from "@/lib/keep-trying";
import { useCurrentUser } from "@/components/current-user-provider";

/** On 3G, how long a signed-out reader's page has the connection to itself. */
const SLOW_WAIT_MS = 12_000;
/** Sign-in was tapped, its kit is here and its service still hasn't answered: long enough to say so. */
const NO_ANSWER_MS = 12_000;

// Sign-in and wallets (Dynamic) without holding up the app. This wrapper
// imports none of Dynamic's SDK: the page renders and works first, then the
// SDK (components/dynamic-runtime.tsx, ~740KB) loads in the background for
// everyone once the page is idle (on a slow connection only after a while, and
// on Data Saver or 2G only when it's needed). Reaching for it sooner — opening sign-in,
// staking, withdrawing, signing out — asks for it straight away; until it's
// there, those show "getting ready" and carry on by themselves.
export function DynamicProvider({ children }: { children: React.ReactNode }) {
  const { load } = useDynamicState();
  const { openId } = useAuthModalState();
  const [Runtime, setRuntime] = useState<ComponentType | null>(null);

  // Signed in: the wallet is what they came to use, so start at once rather
  // than waiting for the page to go idle (that wait was ~0.5–2.5s).
  const signedIn = useCurrentUser() !== null;

  // Everyone, in the background, once the page has settled.
  useEffect(() => {
    // A sign-out that didn't finish last time has to complete, and a
    // signed-in visitor needs their wallet: load now.
    if (signOutPending() || signedIn) {
      requestDynamic();
      return;
    }
    const speed = connectionSpeed();
    if (speed === "minimal") return;
    if (speed === "slow") {
      const t = window.setTimeout(() => requestDynamic(), SLOW_WAIT_MS);
      return () => window.clearTimeout(t);
    }
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(() => requestDynamic(), { timeout: 2500 });
      return () => w.cancelIdleCallback?.(id);
    }
    const t = window.setTimeout(() => requestDynamic(), 1200);
    return () => window.clearTimeout(t);
  }, [signedIn]);

  // Someone tapped Sign in / Sign up before it arrived: load now.
  useEffect(() => {
    if (openId > 0) requestDynamic();
  }, [openId]);

  // Fetch the runtime once it's been asked for. A dropped connection can cut the
  // download short, so it tries again by itself before offering a retry.
  useEffect(() => {
    if (load !== "loading" || Runtime) return;
    let cancelled = false;
    keepTrying(() => import("./dynamic-runtime"), { stopped: () => cancelled })
      .then((m) => {
        if (!cancelled) setRuntime(() => m.DynamicRuntime);
      })
      .catch(() => {
        if (!cancelled) markDynamicFailed();
      });
    return () => {
      cancelled = true;
    };
  }, [load, Runtime]);

  // Every try failed: start over as soon as the connection is back.
  useEffect(() => {
    if (load !== "failed") return;
    window.addEventListener("online", requestDynamic);
    return () => window.removeEventListener("online", requestDynamic);
  }, [load]);

  // The kit is here but its service isn't answering (blocked, or down).
  const [unanswered, setUnanswered] = useState(0);
  useEffect(() => {
    if (openId === 0 || load === "ready" || !Runtime) return;
    const t = window.setTimeout(() => setUnanswered(openId), NO_ANSWER_MS);
    return () => window.clearTimeout(t);
  }, [openId, load, Runtime]);
  const noAnswer = Runtime !== null && load === "loading" && openId > 0 && unanswered === openId;

  // Only while the kit itself is still downloading (or failed): once its code
  // is here, Dynamic shows its own sign-in window straight away.
  const opening = openId > 0 && load !== "ready" && (!Runtime || load === "failed");

  return (
    <>
      {children}
      {Runtime && <Runtime />}
      {/* Tapped Sign in before the sign-in kit arrived: say so instead of looking dead. */}
      {(opening || noAnswer) && (
        <div
          role="status"
          className="fixed left-4 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-50 flex w-fit items-center gap-2 rounded-full bg-surface-elevated px-4 py-2 text-label text-foreground shadow-pop md:inset-x-0 md:bottom-8 md:mx-auto"
        >
          {noAnswer ? (
            <button type="button" onClick={() => window.location.reload()} className="font-semibold">
              Sign-in isn&rsquo;t answering. Tap to try again
            </button>
          ) : load === "failed" ? (
            <button type="button" onClick={() => requestDynamic()} className="font-semibold">
              Sign-in didn&rsquo;t load — tap to retry
            </button>
          ) : (
            <>
              <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
              Opening sign-in…
            </>
          )}
        </div>
      )}
    </>
  );
}
