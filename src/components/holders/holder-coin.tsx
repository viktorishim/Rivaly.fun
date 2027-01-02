"use client";

import dynamic from "next/dynamic";
import { createContext, useContext, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import coin from "./coin-small.svg";

// The coin beside a holder's name. Who wears one arrives with the page, so a
// name never waits on a lookup. The coin is sized by the text it sits next to.

interface Wearers {
  /** Whether this visitor can open the holders page yet. */
  open: boolean;
  has: (who: string) => boolean;
  /** Shows your own change at once, before the next page brings the new list. */
  setMine: (keys: string[], on: boolean) => void;
  /** Opens the card that says what the coin means. */
  tell: (name: ReactNode) => void;
}
const WearersContext = createContext<Wearers>({ open: false, has: () => false, setMine: () => undefined, tell: () => undefined });

// Downloaded on the first tap: most visits never open it.
const CoinCard = dynamic(() => import("./coin-card").then((m) => m.CoinCard), { ssr: false });

/** `wearers` holds each wearer's id and username, because some lists only know one of them. */
export function WearersProvider({ wearers, open, children }: { wearers: string[]; open: boolean; children: ReactNode }) {
  const [mine, setMine] = useState<{ keys: string[]; on: boolean } | null>(null);
  const [card, setCard] = useState<{ name: ReactNode; open: boolean } | null>(null);
  const value = useMemo<Wearers>(() => {
    const all = new Set(wearers);
    return {
      open,
      has: (who) => (mine?.keys.includes(who) ? mine.on : all.has(who)),
      setMine: (keys, on) => setMine({ keys, on }),
      tell: (name) => setCard({ name, open: true }),
    };
  }, [wearers, open, mine]);
  return (
    <WearersContext.Provider value={value}>
      {children}
      {card && <CoinCard open={card.open} name={card.name} onClose={() => setCard({ ...card, open: false })} />}
    </WearersContext.Provider>
  );
}

export const useWearers = () => useContext(WearersContext);

export function CoinMark({ className = "h-[1.1em] w-[1.1em]" }: { className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- a 1 KB drawing; the image optimizer would only add latency
  return <img src={coin.src} alt="$RIVALY holder" title="$RIVALY holder" draggable={false} className={`inline-block shrink-0 ${className}`} />;
}

/**
 * A name, with the coin after it if this person wears one. A long name
 * shortens; the coin always shows. Tapping the coin says what it is, even where
 * the whole row opens a profile.
 */
export function HolderName({ of, children }: { of: string | null | undefined; children: ReactNode }) {
  const { has, tell } = useWearers();
  if (!of || !has(of)) return <>{children}</>;
  const open = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    tell(children);
  };
  return (
    <span className="inline-flex max-w-full items-center gap-[0.3em] align-bottom">
      <span className="min-w-0 truncate">{children}</span>
      {/* Not a real button: names often sit inside a link, which can't hold one. */}
      <span onClick={open} className="relative inline-flex shrink-0 cursor-pointer before:absolute before:-inset-2 before:content-['']">
        <CoinMark />
      </span>
    </span>
  );
}
