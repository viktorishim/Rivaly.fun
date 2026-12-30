"use client";

import { showCoin } from "@/app/holders/actions";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Avatar } from "@/components/avatar";
import { useCurrentUser } from "@/components/current-user-provider";
import { Button, ButtonLink, buttonClasses } from "@/components/ui/button";
import { IconButton, Segmented, Tabs } from "@/components/ui/controls";
import { haptic } from "@/lib/haptics";
import { bringIntoView } from "@/lib/bring-into-view";
import type { Match } from "@/lib/types";
import { useRealMatches, type RealMatches } from "@/lib/use-real-matches";
import { fetchRoomsForProfile, type RoomWithMatch } from "@/lib/use-real-rooms";
import { CoinMark, useWearers } from "./holder-coin";
import { BadgeScene, EXAMPLES, FeatureScene, MatchScene, TunnelScene, type Pairing } from "./perk-scenes";

// The four things $RIVALY holders get, each a scene you can open. Opening one
// puts something to try beside it. Only the coin is switched on, once the holder
// check is; the others say they aren't live and save nothing.

type PerkId = "feature" | "match" | "early" | "badge";

const PERKS: { id: PerkId; tab: string; title: string; line: string; body: string; status: string; tone: string }[] = [
  {
    id: "feature",
    tab: "Room",
    title: "Feature your room",
    line: "Front and centre.",
    body: "Pick a room you host and it goes into Exploding now, the first thing people see on Rivaly.",
    status: "This is a preview.",
    tone: "bg-yes text-white",
  },
  {
    id: "match",
    tab: "Match",
    title: "Choose the big match",
    line: "One vote a week.",
    body: "Holders vote each week. The match that wins goes to the top of Rivaly for everyone.",
    status: "A pick here doesn’t count.",
    tone: "bg-surface-elevated text-foreground",
  },
  {
    id: "early",
    tab: "Early",
    title: "Get there early",
    line: "First in line.",
    body: "New features open to holders first, while there’s still time to shape them.",
    status: "There’s nothing to try so far.",
    tone: "bg-surface-elevated text-foreground",
  },
  {
    id: "badge",
    tab: "Badge",
    title: "Wear the coin",
    line: "Beside your name.",
    body: "The coin sits beside your name in chat, rooms, the Arena and on your profile.",
    status: "This is a preview.",
    tone: "bg-money text-white",
  },
];

// The open perk lives in the address (#perk-badge), so Back closes it and a
// link can open it.
const PREFIX = "#perk-";
const CHANGED = "rivaly:perk";

function subscribe(cb: () => void) {
  const events = ["popstate", "hashchange", CHANGED];
  events.forEach((e) => window.addEventListener(e, cb));
  return () => events.forEach((e) => window.removeEventListener(e, cb));
}
const readHash = () => window.location.hash;

function go(id: PerkId | null, replace = false) {
  const url = window.location.pathname + window.location.search + (id ? PREFIX + id : "");
  const change = () => {
    window.history[replace ? "replaceState" : "pushState"](null, "", url);
    flushSync(() => window.dispatchEvent(new Event(CHANGED)));
  };
  // The scene grows out of its tile where the browser can do that; elsewhere it just opens.
  if (document.startViewTransition && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) document.startViewTransition(change);
  else change();
}

const pairingOf = (m: Match): Pairing => ({ home: m.homeTeam, away: m.awayTeam });

const NOT_LIVE = "Not live yet";

/** `coinOpen`: this visitor can put the coin on for real. */
export function HolderPerks({ community, coinOpen }: { community: string; coinOpen: boolean }) {
  const hash = useSyncExternalStore(subscribe, readHash, () => "");
  const open = PERKS.find((p) => PREFIX + p.id === hash)?.id;
  const top = useRef<HTMLDivElement>(null);
  const fixtures = useRealMatches();
  const next = fixtures.matches.filter((m) => m.status === "scheduled").slice(0, 4);
  const pairings = next.length > 0 ? next.map(pairingOf) : EXAMPLES;
  const name = useCurrentUser()?.displayName || "Your name";

  // On a phone the tiles can be half off the screen when one is tapped.
  useEffect(() => {
    if (open && top.current && top.current.getBoundingClientRect().top < 64) top.current.scrollIntoView({ block: "start" });
  }, [open]);

  return (
    <div ref={top} className="mt-6 scroll-mt-20 md:mt-8">
      {!open && (
        <div className="grid grid-cols-2 gap-2 md:gap-3">
          {PERKS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => go(p.id)}
              className={`perk-tile press flex flex-col overflow-hidden rounded-card text-left ${p.tone}`}
            >
              <span className="relative block min-h-44 w-full flex-1 overflow-hidden md:min-h-64" style={{ viewTransitionName: `perk-${p.id}` }}>
                {p.id === "feature" && <FeatureScene pairing={pairings[0]} />}
                {p.id === "match" && <MatchScene pairings={pairings} />}
                {p.id === "early" && <TunnelScene />}
                {p.id === "badge" && <BadgeScene name={name} />}
              </span>
              <span className="block w-full px-4 pb-4 pt-3 md:px-6 md:pb-6 md:pt-4">
                <span className="block text-balance font-display text-title-3 font-bold leading-tight md:text-title-1 md:leading-[1.1]">{p.title}</span>
                <span className="mt-1 block text-body font-normal leading-snug opacity-90 md:mt-2 md:text-body-lg">{p.line}</span>
                <span className="mt-2 block text-body font-semibold leading-snug md:text-body-lg">{p.id === "badge" && coinOpen ? "Live now" : NOT_LIVE}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      {open && (
        <div className="overflow-hidden rounded-card bg-surface edge">
          <div className="flex items-end gap-2 border-b border-line pl-2 pr-4 pt-2 md:pl-4">
            <div className="pb-1">
              <IconButton label="All perks" size={36} onClick={() => go(null)}>
                <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden fill="none">
                  <path d="M11 3.5 5.5 9l5.5 5.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </IconButton>
            </div>
            <Tabs tabs={PERKS.map((p) => ({ id: p.id, label: p.tab }))} value={open} onChange={(id) => go(id, true)} track={false} className="min-w-0 flex-1 pt-2" />
          </div>
          {open === "feature" && <FeatureRoom fallback={pairings[0]} />}
          {open === "match" && <BigMatch next={next} pairings={pairings} fixtures={fixtures} />}
          {open === "early" && <EarlyAccess community={community} />}
          {open === "badge" && <Badge live={coinOpen} />}
        </div>
      )}
    </div>
  );
}

/** One perk opened: its scene and what it is, and the thing to try beside it. */
function Split({ id, scene, live = false, children }: { id: PerkId; scene: ReactNode; live?: boolean; children: ReactNode }) {
  const p = PERKS.find((x) => x.id === id)!;
  return (
    <div className="grid md:min-h-[32rem] md:grid-cols-2">
      <div className={`flex flex-col ${p.tone}`}>
        <div className="relative h-56 overflow-hidden md:h-auto md:min-h-64 md:flex-1" style={{ viewTransitionName: `perk-${id}` }}>
          {scene}
        </div>
        <div className="px-5 pb-6 pt-4 md:px-8 md:pb-8">
          <h3 className="text-balance font-display text-title-2 font-bold md:text-title-1">{p.title}</h3>
          <p className="mt-2 max-w-sm text-pretty text-body-lg font-normal leading-relaxed">{p.body}</p>
          <p className="mt-4 text-pretty text-body-lg font-semibold">{live ? "Live now. Anyone who sees it knows you hold $RIVALY." : `${NOT_LIVE}. ${p.status}`}</p>
        </div>
      </div>
      <div className="flex min-w-0 flex-col px-5 py-6 md:p-8">{children}</div>
    </div>
  );
}

const row = (on: boolean) =>
  `press-row flex min-h-14 w-full items-center justify-between gap-3 rounded-control px-4 py-2 text-left transition-colors duration-100 ${on ? "bg-foreground text-background" : "bg-surface-elevated text-foreground hover:bg-surface-3"}`;

function Tick() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden className="shrink-0">
      <path d="m4 9.5 3.5 3.5L14 5.5" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function FeatureRoom({ fallback }: { fallback: Pairing }) {
  const user = useCurrentUser();
  const [rooms, setRooms] = useState<RoomWithMatch[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const userId = user?.id;

  useEffect(() => {
    if (!userId) return;
    let gone = false;
    fetchRoomsForProfile(userId).then(
      ({ created }) => !gone && setRooms(created.filter(({ room }) => room.visibility === "public" && (room.status === "open" || room.status === "live")).slice(0, 4)),
      () => !gone && setFailed(true),
    );
    return () => {
      gone = true;
    };
  }, [userId]);

  const shown = rooms?.find(({ room }) => room.id === picked) ?? rooms?.[0];

  return (
    <Split id="feature" scene={<FeatureScene pairing={shown ? pairingOf(shown.match) : fallback} claim={shown?.room.prediction} />}>
      <div className="my-auto">
        {rooms && rooms.length > 0 ? (
          <>
            <h4 className="font-display text-title-3 text-foreground md:text-title-2">Which room goes first?</h4>
            <div role="radiogroup" aria-label="Your open rooms" className="mt-3 flex flex-col gap-2">
              {rooms.map(({ room }) => {
                const on = room.id === shown?.room.id;
                return (
                  <button key={room.id} type="button" role="radio" aria-checked={on} onClick={() => setPicked(room.id)} className={row(on)}>
                    <span className="min-w-0 truncate text-body font-semibold">{room.prediction}</span>
                    {on && <Tick />}
                  </button>
                );
              })}
            </div>
          </>
        ) : user && !rooms && !failed ? (
          <p className="text-body text-secondary">Finding your rooms</p>
        ) : (
          <>
            <h4 className="font-display text-title-3 text-foreground md:text-title-2">See yours up there</h4>
            <p className="mt-2 max-w-sm text-pretty text-body-lg font-normal text-secondary">
              {failed ? "We couldn’t load your rooms. Try again in a moment." : user ? "You have no open public rooms. Create one and it shows here." : "Sign in and pick one of your own rooms."}
            </p>
            {!failed && (
              <ButtonLink href={user ? "/rooms/create" : "/login"} variant="inverse" size="lg" className="mt-4">
                {user ? "Create a room" : "Sign in"}
              </ButtonLink>
            )}
          </>
        )}
      </div>
    </Split>
  );
}

const when = (m: Match) => new Date(m.kickoffAt).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function BigMatch({ next, pairings, fixtures: { isLoading, failed, retry } }: { next: Match[]; pairings: Pairing[]; fixtures: RealMatches }) {
  const [picked, setPicked] = useState<string | null>(null);
  const pick = next.find((m) => m.id === picked);

  return (
    <Split id="match" scene={<MatchScene pairings={pairings} picked={pick && pairingOf(pick)} />}>
      <h4 className="font-display text-title-3 text-foreground md:text-title-2">Which one leads the week?</h4>
      {next.length > 0 ? (
        <div role="radiogroup" aria-label="Coming matches" className="mt-3 flex flex-col gap-2">
          {next.map((m) => {
            const on = m.id === picked;
            return (
              <button key={m.id} type="button" role="radio" aria-checked={on} onClick={() => setPicked(m.id)} className={row(on)}>
                <span className="min-w-0">
                  <span className="block truncate text-body font-semibold">
                    {m.homeTeam} v {m.awayTeam}
                  </span>
                  <span className={`block truncate text-label font-normal ${on ? "opacity-80" : "text-secondary"}`}>
                    {m.competition}, {when(m)}
                  </span>
                </span>
                {on && <Tick />}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="mt-3">
          <p className="text-body text-secondary">{failed ? "We couldn’t load the matches." : isLoading ? "Finding the next matches" : "No matches are listed right now."}</p>
          {failed && (
            <Button onClick={retry} className="mt-4">
              Try again
            </Button>
          )}
        </div>
      )}
      {pick && (
        <ButtonLink href={`/rooms/create?matchId=${encodeURIComponent(pick.id)}`} variant="inverse" size="lg" className="mt-6 self-start">
          Open a room for it
        </ButtonLink>
      )}
    </Split>
  );
}

function EarlyAccess({ community }: { community: string }) {
  const steps = [
    { who: "Holders", what: "Use it first and tell us what’s wrong.", tone: "bg-yes text-white", at: "" },
    { who: "We fix it", what: "What you say changes what we ship.", tone: "bg-surface-3 text-foreground", at: "ml-[12%]" },
    { who: "Everyone", what: "It opens to all of Rivaly.", tone: "bg-surface-elevated text-foreground", at: "ml-[24%]" },
  ];
  return (
    <Split id="early" scene={<TunnelScene />}>
      <h4 className="font-display text-title-3 text-foreground md:text-title-2">Who walks out when</h4>
      <ol className="mt-3 flex flex-col gap-2">
        {steps.map((s) => (
          <li key={s.who} className={`rounded-control px-4 py-3 ${s.tone} ${s.at}`}>
            <p className="text-body font-semibold">{s.who}</p>
            <p className="text-label font-normal">{s.what}</p>
          </li>
        ))}
      </ol>
      <div className="mt-6 md:mt-auto md:pt-6">
        <p className="text-body text-secondary">You can already tell us what to build next.</p>
        <a href={community} target="_blank" rel="noopener" className={buttonClasses({ variant: "inverse", size: "lg", className: "mt-4" })}>
          Tell us on Telegram
        </a>
      </div>
    </Split>
  );
}

/** Three places the coin turns up, drawn with your own name. */
function Badge({ live }: { live: boolean }) {
  const user = useCurrentUser();
  const { has, setMine } = useWearers();
  const [trying, setTrying] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const real = live && !!user;
  const wearing = real && has(user.id);
  // Until it's really on, the picture shows how it would look.
  const shown = real ? wearing || trying : trying;
  const name = user?.displayName || "Your name";
  const face = <Avatar name={name} size={36} imageUrl={user?.avatarUrl} />;
  const called = (
    <span className="inline-flex min-w-0 max-w-full items-center gap-[0.3em]">
      <span className="truncate">{name}</span>
      <span className={`coin-drop shrink-0 leading-none ${shown ? "" : "coin-off"}`}>
        <CoinMark className="h-[1.15em] w-[1.15em]" />
      </span>
    </span>
  );

  async function change(on: boolean) {
    if (!user) return;
    setBusy(true);
    setProblem(null);
    const done = await showCoin(on).catch(() => ({ ok: false, error: "We couldn’t reach Rivaly. Check your connection and try again." }) as const);
    setBusy(false);
    if (!done.ok) return setProblem(done.error);
    haptic("tick");
    setTrying(on);
    setMine([user.id, user.username], on);
  }

  return (
    <Split id="badge" live={live} scene={<BadgeScene name={name} on={shown} />}>
      <h4 className="font-display text-title-3 text-foreground md:text-title-2">{wearing ? "You’re wearing it" : "Where people see it"}</h4>
      <div className="mt-3 divide-y divide-line rounded-card bg-surface-elevated edge">
        <div className="flex items-center gap-3 px-4 py-4">
          {face}
          <div className="min-w-0 flex-1">
            <p className="text-body font-bold text-yes-ink">{called}</p>
            <p className="text-body text-foreground">This one&rsquo;s going to the last minute</p>
          </div>
          <span className="shrink-0 text-caption text-secondary">Chat</span>
        </div>
        <div className="flex items-center gap-3 px-4 py-4">
          {face}
          <p className="min-w-0 flex-1 text-body font-semibold text-foreground">{called}</p>
          <span className="shrink-0 text-caption text-secondary">Rooms and Arena</span>
        </div>
        <div className="flex items-center gap-3 px-4 py-4">
          <div className="min-w-0 flex-1">
            <p className="font-display text-title-2 text-foreground">{called}</p>
            <p className="truncate text-body text-secondary">{user ? `@${user.username}` : "@you"}</p>
          </div>
          <span className="shrink-0 text-caption text-secondary">Profile</span>
        </div>
      </div>
      <div className="mt-6">
        {real ? (
          <Button variant={wearing ? "secondary" : "inverse"} size="lg" pending={busy} onClick={() => void change(!wearing)}>
            {wearing ? "Take it off" : "Wear the coin"}
          </Button>
        ) : live ? (
          <ButtonLink href="/login?next=/holders" variant="inverse" size="lg">
            Sign in to wear it
          </ButtonLink>
        ) : (
          <Segmented
            options={[
              { id: "on", label: "Show coin" },
              { id: "off", label: "Hide coin" },
            ]}
            value={trying ? "on" : "off"}
            onChange={(v) => setTrying(v === "on")}
            className="w-full max-w-xs"
          />
        )}
        {problem ? (
          <p ref={bringIntoView} role="alert" className="mt-4 scroll-mb-28 text-pretty text-body font-semibold text-foreground">{problem}</p>
        ) : (
          real && <p className="mt-4 text-pretty text-body text-secondary">It comes off by itself if you stop holding enough.</p>
        )}
      </div>
    </Split>
  );
}
