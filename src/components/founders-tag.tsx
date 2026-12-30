"use client";

import { useEffect, useId, useState } from "react";
import { MARK_PATHS, MARK_VIEWBOX } from "@/lib/brand";

/** The Rivaly mark struck in gold: light falls across it from the top left. */
function GoldMark({ height }: { height: number }) {
  const id = useId();
  const m = MARK_PATHS.small;
  return (
    <svg aria-hidden viewBox={MARK_VIEWBOX} height={height} width={(height * 94) / 108} className="block shrink-0">
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="22" y1="8" x2="98" y2="112">
          <stop offset="0" stopColor="var(--gold-light)" />
          <stop offset="0.5" stopColor="var(--gold-mid)" />
          <stop offset="1" stopColor="var(--gold-deep)" />
        </linearGradient>
      </defs>
      <path fill={`url(#${id})`} d={m.left} />
      <path fill={`url(#${id})`} d={m.right} />
      <circle fill="var(--gold-light)" cx="60" cy="60" r={m.spot} />
    </svg>
  );
}

/** At the top of a room hosted by Rivaly's founder. It says who's hosting, never that the call is a safer one. */
export function FoundersTag() {
  return (
    <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-label font-medium text-gold-ink">
      <GoldMark height={15} />
      Founders room
    </span>
  );
}

/**
 * The same mark on a card: only the mark until it's tapped, then its name
 * slides out beside it for a moment. It opens over the card, so nothing moves.
 */
export function FoundersMark() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => setOpen(false), 3000);
    return () => window.clearTimeout(t);
  }, [open]);
  return (
    <button
      type="button"
      aria-label="Founders room"
      onClick={(e) => {
        // The card underneath is a link.
        e.preventDefault();
        e.stopPropagation();
        setOpen((o) => !o);
      }}
      className="relative flex shrink-0 items-center transition-transform duration-100 ease-out before:absolute before:-inset-3 active:scale-[0.9]"
    >
      <span
        aria-hidden
        className={`pointer-events-none absolute right-full whitespace-nowrap bg-surface pl-3 pr-2 text-label font-medium text-gold-ink transition-[opacity,transform] duration-200 ease-out group-hover:bg-surface-elevated motion-reduce:transition-none ${open ? "opacity-100" : "translate-x-2 opacity-0"}`}
      >
        Founders room
      </span>
      <GoldMark height={18} />
    </button>
  );
}
