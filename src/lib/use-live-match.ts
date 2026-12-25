"use client";

import { useMemo, useSyncExternalStore } from "react";
import { freshest, heardMatch, onHeard } from "@/lib/live-match";
import type { Match } from "@/lib/types";

/** The page's match, with whatever has been heard live since it was drawn. */
export function useLiveMatch(match: Match): Match {
  const heard = useSyncExternalStore(onHeard, () => heardMatch(match.id), () => undefined);
  return useMemo(() => freshest(match, heard), [match, heard]);
}
