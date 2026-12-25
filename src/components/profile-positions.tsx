"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { readPublic } from "@/lib/public-reads/client";
import { fetchRoomsForProfile, type RoomWithMatch } from "@/lib/use-real-rooms";
import { isClosedRoom as isClosed, positionOf } from "@/lib/position";
import { abbreviateClaim, teamIdentity } from "@/lib/team-identity";
import { formatMoney } from "@/lib/mock-data";
import type { EntrySide } from "@/lib/types";
import { useRetry } from "@/lib/use-retry";
import { LoadFailed } from "./empty-rooms";
import { TeamCrest } from "./team-crest";
import { ButtonLink, Skeleton } from "./ui";

/** This profile's own stake in a room: which side, how much, and how it ended. */
export interface ProfileStake {
  side: EntrySide;
  amountCents: number;
  isWinner: boolean | null;
  payoutCents: number | null;
}

// Every real room this profile created or joined, deduped — same data as
// Rooms > My Rooms — plus their stake in each (readable for public rooms,
// the same stakes a room shows anyone). One hook for both the tab's "(n)"
// count and the list, so the two can never disagree.
export function useProfilePositions(profileId: string): { items: RoomWithMatch[]; stakes: Record<string, ProfileStake>; isLoading: boolean; failed: boolean; retry: () => void } {
  const [state, setState] = useState<{ id: string; items: RoomWithMatch[]; stakes: Record<string, ProfileStake> } | null>(null);
  const [failed, setFailed] = useState(false);
  const { attempt, retry } = useRetry(failed);
  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchRoomsForProfile(profileId), readPublic("profile-stakes", profileId)]).then(([{ created, joined }, rows]) => {
      if (cancelled) return;
      const all = [...created, ...joined].filter((r, i, arr) => arr.findIndex((x) => x.room.id === r.room.id) === i);
      const stakes: Record<string, ProfileStake> = {};
      for (const r of rows) {
        stakes[r.room_id] = { side: r.side, amountCents: r.amount_cents, isWinner: r.is_winner, payoutCents: r.payout_cents };
      }
      setState({ id: profileId, items: all, stakes });
      setFailed(false);
    }).catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [profileId, attempt]);
  const mine = state?.id === profileId;
  return { items: mine ? state.items : [], stakes: mine ? state.stakes : {}, isLoading: !mine && !failed, failed: !mine && failed, retry };
}

type Call = RoomWithMatch & { stake?: ProfileStake };
const endedAt = ({ room }: RoomWithMatch) => +new Date(room.settledAt ?? room.createdAt);

/** Still running first (soonest kick-off on top), then what's finished, by month, newest first. */
export function groupCalls(items: RoomWithMatch[], stakes: Record<string, ProfileStake>, now: Date): { title: string; calls: Call[] }[] {
  const all: Call[] = items.map((i) => ({ ...i, stake: stakes[i.room.id] }));
  const open = all.filter((c) => !isClosed(c.room.status)).sort((a, b) => +new Date(a.match.kickoffAt) - +new Date(b.match.kickoffAt));
  const groups = open.length ? [{ title: "Open", calls: open }] : [];
  for (const c of all.filter((x) => isClosed(x.room.status)).sort((a, b) => endedAt(b) - endedAt(a))) {
    const d = new Date(endedAt(c));
    const title = d.toLocaleDateString("en-GB", d.getFullYear() === now.getFullYear() ? { month: "long" } : { month: "long", year: "numeric" });
    const last = groups[groups.length - 1];
    if (last?.title === title) last.calls.push(c);
    else groups.push({ title, calls: [c] });
  }
  return groups;
}

// Open: what the stake would pay if its side won, from the room's pot as it
// stands (the settlement's own maths and the room's own fee). Closed: how it
// actually ended. A room they host without a stake just says so.
function outcomeOf({ room, stake }: Call): ReactNode {
  if (!stake) return <span className="text-tertiary">Hosting</span>;
  const pos = positionOf(room, stake);
  const text: Record<typeof pos.state, ReactNode> = {
    won: <span className="font-semibold text-money-ink">+{formatMoney(pos.profitCents)}</span>,
    lost: <span className="text-secondary">−{formatMoney(stake.amountCents)}</span>,
    refunded: <span className="text-tertiary">Refunded</span>,
    // Nobody was on the other side: just the stake back.
    "stake-back": <span className="text-tertiary">Stake back</span>,
    waiting: <span className="text-secondary">No rival yet</span>,
    open: (
      <span className="text-secondary">
        to win <b className="font-semibold text-foreground">{formatMoney(pos.profitCents)}</b>
      </span>
    ),
  };
  return text[pos.state];
}

function CallRow({ call }: { call: Call }) {
  const { room, match, stake } = call;
  const home = teamIdentity(match.homeTeam).code;
  const away = teamIdentity(match.awayTeam).code;
  const fixture = match.homeScore != null && match.awayScore != null ? `${home} ${match.homeScore}–${match.awayScore} ${away}` : `${home} v ${away}`;
  return (
    <Link
      href={`/rooms/${room.id}`}
      className="press-row relative -mx-4 flex min-h-16 items-center gap-3 px-4 py-3 before:absolute before:left-[68px] before:right-4 before:top-0 before:h-px before:bg-line before:content-[''] first:before:hidden md:mx-0 md:px-0 md:before:left-[52px] md:before:right-0"
    >
      <span className="relative h-9 w-10 shrink-0">
        <span className="absolute left-0 top-0">
          <TeamCrest name={match.homeTeam} size={22} />
        </span>
        <span className="absolute bottom-0 right-0">
          <TeamCrest name={match.awayTeam} size={22} />
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body font-semibold text-foreground">{abbreviateClaim(room.prediction, match.homeTeam, match.awayTeam)}</span>
        <span className="mt-0.5 block truncate text-label tabular-nums text-secondary">
          {stake && (
            <>
              <b className={`font-semibold ${stake.side === "yes" ? "text-yes-ink" : "text-no-ink"}`}>{stake.side === "yes" ? "Yes" : "No"}</b> {formatMoney(stake.amountCents)} ·{" "}
            </>
          )}
          {fixture}
        </span>
      </span>
      <span className="shrink-0 text-body tabular-nums">{outcomeOf(call)}</span>
    </Link>
  );
}

/** Every call this profile has made, open and finished, as compact rows. */
export function ProfileCalls({ items, stakes, isLoading, failed, retry, isSelf }: ReturnType<typeof useProfilePositions> & { isSelf: boolean }) {
  const [now] = useState(() => new Date());
  if (isLoading)
    return (
      <div className="mt-3 flex flex-col gap-3" aria-busy>
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-14" />
        ))}
      </div>
    );
  if (failed) return <LoadFailed what="calls" onRetry={retry} />;
  if (items.length === 0)
    return (
      <div className="py-10 text-center">
        <p className="text-body text-secondary">No calls yet.</p>
        {isSelf && (
          <ButtonLink href="/rooms/create" variant="primary" size="md" className="mt-4">
            Make your first call
          </ButtonLink>
        )}
      </div>
    );
  return groupCalls(items, stakes, now).map((g, i) => (
    <section key={g.title} className={i ? "mt-4" : "mt-3"}>
      <h2 className="text-label text-secondary">{g.title}</h2>
      <div>
        {g.calls.map((c) => (
          <CallRow key={c.room.id} call={c} />
        ))}
      </div>
    </section>
  ));
}
