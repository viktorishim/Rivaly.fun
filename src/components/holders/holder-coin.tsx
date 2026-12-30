"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import coin from "./coin-small.svg";

// The coin beside a holder's name. Who wears one arrives with the page, so a
// name never waits on a lookup. The coin is sized by the text it sits next to.

interface Wearers {
  /** Whether this visitor can open the holders page yet. */
  open: boolean;
  has: (who: string) => boolean;
  /** Shows your own change at once, before the next page brings the new list. */
  setMine: (keys: string[], on: boolean) => void;
}
const WearersContext = createContext<Wearers>({ open: false, has: () => false, setMine: () => undefined });

/** `wearers` holds each wearer's id and username, because some lists only know one of them. */
export function WearersProvider({ wearers, open, children }: { wearers: string[]; open: boolean; children: ReactNode }) {
  const [mine, setMine] = useState<{ keys: string[]; on: boolean } | null>(null);
  const value = useMemo<Wearers>(() => {
    const all = new Set(wearers);
    return {
      open,
      has: (who) => (mine?.keys.includes(who) ? mine.on : all.has(who)),
      setMine: (keys, on) => setMine({ keys, on }),
    };
  }, [wearers, open, mine]);
  return <WearersContext.Provider value={value}>{children}</WearersContext.Provider>;
}

export const useWearers = () => useContext(WearersContext);

export function CoinMark({ className = "h-[1.1em] w-[1.1em]" }: { className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- a 1 KB drawing; the image optimizer would only add latency
  return <img src={coin.src} alt="$RIVALY holder" title="$RIVALY holder" draggable={false} className={`inline-block shrink-0 ${className}`} />;
}

/** A name, with the coin after it if this person wears one. A long name shortens; the coin always shows. */
export function HolderName({ of, children }: { of: string | null | undefined; children: ReactNode }) {
  const { has } = useWearers();
  if (!of || !has(of)) return <>{children}</>;
  return (
    <span className="inline-flex max-w-full items-center gap-[0.3em] align-bottom">
      <span className="min-w-0 truncate">{children}</span>
      <CoinMark />
    </span>
  );
}
