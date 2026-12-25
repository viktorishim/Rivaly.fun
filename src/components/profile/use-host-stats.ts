"use client";

import { useEffect, useState } from "react";
import { readPublic } from "@/lib/public-reads/client";

export interface HostStats {
  /** Everything staked in the rooms they host, in cents. */
  pot: number;
  /** What hosting has earned them, in cents: null unless they chose to show it, or it's you. */
  earnings: number | null;
}

/** null until read, and for anyone whose rooms have held no money. */
export function useHostStats(profileId: string): HostStats | null {
  const [s, setS] = useState<{ id: string; stats: HostStats } | null>(null);
  useEffect(() => {
    let live = true;
    readPublic("host", profileId).then(
      ([row]) => {
        if (live && row) setS({ id: profileId, stats: { pot: Number(row.pot_hosted_cents), earnings: row.earnings_cents === null ? null : Number(row.earnings_cents) } });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [profileId]);
  return s?.id === profileId && s.stats.pot > 0 ? s.stats : null;
}
