import type { CardNumbers } from "@/lib/player-card-client";

/** The Rivaly card, small: rating and tier on the card's own artwork. Tap opens the full card. */
export function MiniCard({ card, onOpen }: { card: CardNumbers; onOpen: () => void }) {
  const rated = card.tier !== null;
  return (
    <button type="button" onClick={onOpen} aria-label={rated ? `Open Rivaly card, rated ${card.rating}, ${card.tier}` : "Open Rivaly card, not rated yet"} className="press relative h-[90px] w-16 shrink-0">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/card-${card.tier ?? "silver"}.png`} alt="" className={`absolute inset-0 h-full w-full ${rated ? "" : "opacity-40 grayscale"}`} />
      <span className={`absolute inset-x-0 top-[22px] text-center font-display text-title-1 tabular-nums ${rated ? "text-black" : "text-foreground"}`}>{card.rating ?? "NR"}</span>
      {rated && <span className="absolute inset-x-0 top-[54px] text-center text-micro capitalize text-black">{card.tier}</span>}
    </button>
  );
}
