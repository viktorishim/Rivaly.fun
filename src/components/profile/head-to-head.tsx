"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { fetchHeadToHead, type HeadToHead as H2H } from "@/lib/player-card-client";
import { useCurrentUser } from "@/components/current-user-provider";
import { RivalCharacter } from "@/components/rival-character";

type Person = { name: string; username: string; avatarUrl: string | null };

// You vs them, on someone else's profile when you're signed in: the score
// over every settled room you took opposite sides in, and a rematch. Nothing
// shows until you've met.
export function HeadToHead({ other }: { other: Person & { id: string } }) {
  const me = useCurrentUser();
  const [h, setH] = useState<H2H | null>(null);

  useEffect(() => {
    if (!me || me.id === other.id) return;
    let live = true;
    void fetchHeadToHead(other.id).then((r) => live && setH(r));
    return () => {
      live = false;
    };
  }, [me, other.id]);

  if (!me || me.id === other.id || !h || h.mine + h.theirs === 0) return null;
  return <HeadToHeadRow me={me} other={other} h={h} />;
}

/** The row itself, data in hand (also previewed on /kit). */
export function HeadToHeadRow({ me, other, h }: { me: { displayName: string; avatarUrl: string | null }; other: Person; h: H2H }) {
  const first = other.name.split(" ")[0];
  const line = h.mine > h.theirs ? `You lead ${h.mine}–${h.theirs}` : h.theirs > h.mine ? `${first} leads ${h.theirs}–${h.mine}` : `Level at ${h.mine}–${h.theirs}`;
  return (
    <div className="mx-4 flex min-h-14 items-center gap-3 border-t border-line">
      <span className="flex shrink-0 -space-x-2">
        <span className="rounded-full ring-2 ring-surface">
          <RivalCharacter name={me.displayName} imageUrl={me.avatarUrl} size={28} />
        </span>
        <span className="rounded-full ring-2 ring-surface">
          <RivalCharacter name={other.name} imageUrl={other.avatarUrl} size={28} />
        </span>
      </span>
      <p className="min-w-0 flex-1 truncate text-body font-semibold text-foreground">{line}</p>
      <Link
        href={`/rooms/create?${h.rematchMatchId ? `matchId=${h.rematchMatchId}&` : ""}vs=${encodeURIComponent(other.username)}`}
        className="press -mr-3 flex min-h-11 shrink-0 items-center px-3 text-label font-semibold text-yes-ink"
      >
        Rematch
      </Link>
    </div>
  );
}
