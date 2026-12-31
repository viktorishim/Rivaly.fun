"use client";

import { useCallback, useRef, useState } from "react";
import { Stadium } from "@/components/room/stadium";
import { SpinCoin } from "./spin-coin";

// The ground at night with the coin over the pitch. The faster someone spins
// the coin, the louder both ends get.

const LEVELS = [0.25, 0.6, 1];
const levelOf = (pace: number) => (pace > 420 ? 2 : pace > 120 ? 1 : 0);

export function HoldersHero() {
  const [level, setLevel] = useState(0);
  const now = useRef(0);
  const onPace = useCallback((pace: number) => {
    const next = levelOf(pace);
    if (next !== now.current) {
      now.current = next;
      setLevel(next);
    }
  }, []);
  const energy = LEVELS[level];

  return (
    <header className="relative -mx-4 h-[36rem] overflow-hidden bg-black text-white md:mx-0 lg:h-[38rem] md:rounded-card">
      <div aria-hidden className="absolute -inset-x-1/4 inset-y-0 md:inset-x-0">
        <Stadium homeTeam="Chelsea" awayTeam="Arsenal" sport="soccer" energy={{ yes: energy, no: energy }} flare={null} flareKey={0} />
      </div>
      <div aria-hidden className="absolute inset-0 bg-[linear-gradient(to_bottom,transparent_45%,rgb(0_0_0/0.85)_82%)] lg:bg-[linear-gradient(to_bottom,transparent_40%,rgb(0_0_0/0.8)),linear-gradient(to_right,rgb(0_0_0/0.6),transparent_60%)]" />
      <div className="absolute left-1/2 top-12 w-80 -translate-x-1/2 lg:left-auto lg:right-12 lg:top-[42%] lg:w-72 lg:-translate-y-1/2 lg:translate-x-0 xl:top-1/2 xl:w-[26rem]">
        <div aria-hidden className="absolute -bottom-6 left-1/2 h-6 w-3/5 -translate-x-1/2 rounded-[50%] bg-black/60 blur-md" />
        <SpinCoin onPace={onPace} />
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 px-4 pb-8 md:px-8 lg:px-12 lg:pb-10">
        <h1 className="font-display whitespace-nowrap text-[clamp(2.75rem,13.5vw,4.5rem)] font-extrabold leading-none tracking-[-0.03em]">Take your seat</h1>
        <p className="mt-3 max-w-sm text-pretty text-body-lg font-normal leading-relaxed text-white/90 lg:max-w-md lg:text-title-3 lg:font-normal lg:leading-relaxed">If you hold $RIVALY, you can wear the coin beside your name now. Three more perks are coming.</p>
      </div>
    </header>
  );
}
