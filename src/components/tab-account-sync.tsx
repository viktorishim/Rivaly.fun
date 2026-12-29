"use client";

import { useEffect } from "react";
import { createClient } from "@/lib/supabase/client";
import { isAccountChangingHere, readLastReload, TAB_ACCOUNT_KEY, tabChange, writeLastReload } from "@/lib/tab-account";

const RELOAD_KEY = "rvl-tab-reload";

/**
 * Keeps this tab on the account that's really signed in. Someone can switch
 * account in another tab; this one would go on showing the old name while the
 * server already acts as the new one. It checks when the tab is returned to,
 * and straight away if it's in view, and loads the page again when they differ.
 */
export function TabAccountSync({ shownId }: { shownId: string | null }) {
  useEffect(() => {
    let stopped = false;

    async function check() {
      if (stopped || document.visibilityState !== "visible" || isAccountChangingHere()) return;
      // Read from this browser; no request unless the session is due for renewal.
      const { data, error } = await createClient().auth.getSession();
      if (stopped || error || isAccountChangingHere()) return;
      try {
        const change = tabChange(shownId, data.session?.user.id ?? null, readLastReload(sessionStorage.getItem(RELOAD_KEY)), Date.now());
        if (!change) return;
        sessionStorage.setItem(RELOAD_KEY, writeLastReload(change, Date.now()));
      } catch {
        return; // no storage: nothing would stop it loading again and again
      }
      window.location.reload();
    }

    const run = () => void check().catch(() => undefined);
    const heard = (e: StorageEvent) => {
      if (e.key !== TAB_ACCOUNT_KEY) return;
      run();
      // A sign-out is announced a moment before the session is gone.
      window.setTimeout(run, 1500);
    };
    window.addEventListener("storage", heard);
    window.addEventListener("focus", run);
    window.addEventListener("pageshow", run);
    document.addEventListener("visibilitychange", run);

    // Tell the other tabs who this one has settled on, only when it's news.
    try {
      const now = shownId ?? "out";
      if (localStorage.getItem(TAB_ACCOUNT_KEY) !== now && !document.hidden) localStorage.setItem(TAB_ACCOUNT_KEY, now);
    } catch {}

    return () => {
      stopped = true;
      window.removeEventListener("storage", heard);
      window.removeEventListener("focus", run);
      window.removeEventListener("pageshow", run);
      document.removeEventListener("visibilitychange", run);
    };
  }, [shownId]);

  return null;
}
