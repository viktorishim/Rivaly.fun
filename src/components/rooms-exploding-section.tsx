"use client";

import { ExplodingCarousel, useExplodingSlides } from "./exploding-carousel";

// Rooms' own Exploding Now — the same carousel as Home:
// the hottest real rooms, topped up with upcoming fixtures.
export function RoomsExplodingSection() {
  const { slides } = useExplodingSlides();
  if (slides.length === 0) return null;

  return (
    // Capped on desktop so the carousel reads as a feature card, not a
    // page-wide banner (lined up with the tabs above); phones unchanged.
    <section className="min-w-0 lg:max-w-[880px]">
      <h2 className="font-display text-xl font-semibold text-foreground">🔥 Exploding now</h2>
      <div className="mt-5">
        <ExplodingCarousel items={slides} />
      </div>
    </section>
  );
}
