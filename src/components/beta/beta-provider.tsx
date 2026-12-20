"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import type { BetaAccess } from "@/lib/beta/access";
import { useCurrentUser } from "../current-user-provider";

// Who needs an access code, from the server (layout.tsx), plus the account
// that just entered one: its screens unlock at once, before the page has
// finished refreshing.

interface Beta {
  /** Staking is limited to people with a code. */
  limited: boolean;
  /** This visitor can't stake until a code is entered (signed out counts). */
  needsCode: boolean;
  unlocked: () => void;
}

const BetaContext = createContext<Beta>({ limited: false, needsCode: false, unlocked: () => {} });

export function BetaProvider({ access, children }: { access: BetaAccess; children: React.ReactNode }) {
  const userId = useCurrentUser()?.id ?? null;
  const [unlockedFor, setUnlockedFor] = useState<string | null>(null);
  const unlocked = useCallback(() => setUnlockedFor(userId), [userId]);
  const { limited, allowed } = access;
  const value = useMemo(
    () => ({ limited, needsCode: limited && !(userId !== null && (allowed || unlockedFor === userId)), unlocked }),
    [limited, allowed, userId, unlockedFor, unlocked],
  );
  return <BetaContext.Provider value={value}>{children}</BetaContext.Provider>;
}

export function useBeta(): Beta {
  return useContext(BetaContext);
}
