"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

const subscribe = (cb: () => void) => {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
};

// No signal: say so once, quietly, and keep the page that's open. Following a
// link with no connection would swap the app for the browser's own error page,
// so links wait until there is one; everything already on screen keeps working.
export function OfflineBar() {
  const offline = useSyncExternalStore(subscribe, () => !navigator.onLine, () => false);
  const [asked, setAsked] = useState(0);

  useEffect(() => {
    if (!offline) return;
    const hold = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.origin !== window.location.origin) return;
      if (a.hash && a.pathname === window.location.pathname) return;
      e.preventDefault();
      e.stopPropagation();
      setAsked((n) => n + 1);
    };
    // On the window, ahead of React's own listeners.
    window.addEventListener("click", hold, true);
    return () => window.removeEventListener("click", hold, true);
  }, [offline]);

  if (!offline) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-50 flex justify-start px-4 md:bottom-8 md:justify-center" role="status">
      <p key={asked} className="rounded-full bg-surface-elevated px-4 py-2 text-label font-semibold text-foreground shadow-pop edge-strong [animation:fade-in-up_200ms_ease-out_both]">
        You&rsquo;re offline. This page stays open.
      </p>
    </div>
  );
}
