"use client";

import { useState } from "react";
import { showCoin } from "@/app/holders/actions";
import { useCurrentUser } from "@/components/current-user-provider";
import { haptic } from "@/lib/haptics";
import { useWearers } from "./holder-coin";

/** Putting your own coin on or taking it off, from any button on the holders page. */
export function useCoin() {
  const user = useCurrentUser();
  const { has, setMine } = useWearers();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  /** True once it's done. */
  async function change(on: boolean): Promise<boolean> {
    if (!user || busy) return false;
    setBusy(true);
    setProblem(null);
    const done = await showCoin(on).catch(() => ({ ok: false, error: "We couldn’t reach Rivaly. Check your connection and try again." }) as const);
    setBusy(false);
    if (!done.ok) {
      setProblem(done.error);
      return false;
    }
    haptic("tick");
    setMine([user.id, user.username], on);
    return true;
  }

  return { wearing: !!user && has(user.id), busy, problem, change };
}
