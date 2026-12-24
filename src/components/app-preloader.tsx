"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { connectionSpeed } from "@/lib/connection";
import { preloadFeed } from "@/lib/arena/feed-cache";
import { useCurrentUser } from "@/components/current-user-provider";
import { preloadMatches } from "@/lib/use-real-matches";

// Whether this page load has moved between pages inside Rivaly — so "back"
// can mean the page before. In memory on purpose: it resets with every full
// load, so a shared link opened fresh never "goes back" to whatever the tab
// showed last time (sessionStorage would outlive the load).
let movedInApp = false;
export const hasInAppHistory = () => movedInApp;

// Warms up the moves people make most — Create Room above all — while the
// phone is idle, so tapping it feels instant: the page's code is fetched and
// the fixtures it lists are already in the shared cache. Waits for the app
// to settle first so it never competes with what's on screen, and skips
// slow and data-saver connections.
export function AppPreloader() {
  const router = useRouter();
  const pathname = usePathname();
  const viewerId = useCurrentUser()?.id ?? null;
  // The path this page load started on; any other path means a move in-app.
  // (A "first run" flag isn't enough: effects run twice in development.)
  const landed = useRef(pathname);

  // Remember that there's an in-app page behind this one. document.referrer
  // can't tell (it never changes on client-side navigation), which is why
  // the room's back button used to guess wrong.
  useEffect(() => {
    if (pathname !== landed.current) movedInApp = true;
  }, [pathname]);

  useEffect(() => {
    if (connectionSpeed() !== "normal") return;

    const warm = () => {
      router.prefetch("/rooms/create");
      router.prefetch("/home");
      void preloadMatches().catch(() => undefined);
      // The Arena opens on its posts, not on grey shapes (it loads its own when you start there).
      if (viewerId && !window.location.pathname.startsWith("/arena")) void preloadFeed(viewerId);
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(warm, { timeout: 2500 });
      return () => w.cancelIdleCallback?.(id);
    }
    const t = window.setTimeout(warm, 1200);
    return () => window.clearTimeout(t);
  }, [router, viewerId]);

  return null;
}
