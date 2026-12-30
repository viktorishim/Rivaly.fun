"use client";

import { HolderName } from "@/components/holders/holder-coin";
import { useEffect, useState } from "react";
import { searchTipPeople } from "@/app/tips/actions";
import { Skeleton } from "@/components/ui";
import type { TipPerson } from "@/lib/tips/flow";
import { Face } from "./face";

function score(p: TipPerson): string | null {
  if (!p.score) return null;
  const { wins, losses } = p.score;
  return wins === losses ? `Level ${wins}–${losses}` : wins > losses ? `You lead ${wins}–${losses}` : `They lead ${losses}–${wins}`;
}

/** Who's getting it: type a username, or pick someone you've played. */
export function FindPerson({ onPick }: { onPick: (p: TipPerson) => void }) {
  const [term, setTerm] = useState("");
  const [found, setFound] = useState<{ term: string; people: TipPerson[] } | null>(null);
  const wanted = term.replace(/^@+/, "").trim();
  useEffect(() => {
    let live = true;
    const id = window.setTimeout(
      () => {
        searchTipPeople(wanted)
          .then((people) => live && setFound({ term: wanted, people }))
          .catch(() => live && setFound({ term: wanted, people: [] }));
      },
      wanted ? 180 : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(id);
    };
  }, [wanted]);
  const current = found?.term === wanted;
  const people = found?.people ?? null;

  return (
    <div className="min-h-[min(600px,72dvh)]">
      <label className="flex h-14 items-center rounded-control bg-surface-elevated px-4 text-title-3 edge-strong focus-within:outline-foreground">
        <span aria-hidden className="text-tertiary">
          @
        </span>
        <input
          autoFocus
          value={term}
          onChange={(e) => setTerm(e.target.value.slice(0, 40))}
          aria-label="Username"
          placeholder="username"
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          className="h-full min-w-0 flex-1 bg-transparent font-medium text-foreground outline-none placeholder:text-tertiary"
        />
      </label>
      {!wanted && people && people.length > 0 && <p className="pt-5 text-label text-secondary">Recent rivals</p>}
      <ul className={`-mx-5 pt-2 transition-opacity duration-150 ${current ? "" : "opacity-60"}`}>
        {people === null
          ? [0, 1, 2].map((i) => (
              <li key={i} className="flex h-16 items-center gap-3 px-5">
                <Skeleton className="h-11 w-11 rounded-full" />
                <Skeleton className="h-4 w-32" />
              </li>
            ))
          : people.map((p) => (
              <li key={p.id}>
                <button type="button" disabled={!p.ready} onClick={() => onPick(p)} className="press-row flex h-16 w-full items-center gap-3 px-5 text-left disabled:opacity-50">
                  <Face name={p.name} avatar={p.avatar} size={44} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body-lg font-semibold text-foreground"><HolderName of={p.id}>{p.name}</HolderName></span>
                    <span className="block truncate text-label text-secondary">@{p.username}</span>
                  </span>
                  <span className="shrink-0 text-label tabular-nums text-secondary">{p.ready ? score(p) : "No wallet yet"}</span>
                </button>
              </li>
            ))}
      </ul>
      {current && people?.length === 0 && <p className="py-8 text-center text-body text-secondary">{wanted ? `Nobody called @${wanted}` : "Type a username to find them."}</p>}
    </div>
  );
}
