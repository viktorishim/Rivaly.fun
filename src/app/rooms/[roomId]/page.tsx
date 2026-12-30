import Link from "next/link";
import { after } from "next/server";
import { formatMoney } from "@/lib/mock-data";
import { getRoomById, getRoomByInviteCode } from "@/lib/supabase/rooms";
import { getMatchById } from "@/lib/supabase/matches";
import { getProfileById } from "@/lib/supabase/profiles";
import { getCurrentProfile } from "@/lib/supabase/current-user";
import { getMyEntryForRoom } from "@/lib/supabase/entries";
import { getRoomCrowd } from "@/lib/supabase/room-crowd";
import { raceFrom } from "@/lib/room-race";
import { encodeMoment, takeoverMoment } from "@/lib/match-event-label";
import { getMatchEventRows, momentsFromRows } from "@/lib/supabase/match-events";
import { buildTimeline } from "@/lib/match-timeline";
import { MIN_STAKE_FLOOR_CENTS, sportOf } from "@/lib/markets";
import { limitsLabel } from "@/lib/stake-limits";
import { stakeCapCents } from "@/lib/chain/stake-cap";
import { MatchTimeline } from "@/components/room/match-timeline";
import { RoomTabs, type ActivityItem } from "@/components/room/room-tabs";
import { playerNames } from "@/lib/match-lineups";
import { matchConditions } from "@/lib/match-conditions";
import { JoinPanel } from "@/components/join-panel";
import { ChatComposer } from "@/components/chat-composer";
import { RoomResult } from "@/components/room-result";
import { RoomResultReveal } from "@/components/room/room-result-reveal";
import { RoomLive } from "@/components/room-live";
import { RoomStage } from "@/components/room/room-stage";
import { SideStands } from "@/components/room/side-stands";
import { RoomTakeSide } from "@/components/room/room-take-side";
import { RoomArenaCta } from "@/components/arena/arena-room-buttons";
import { settleOnView } from "@/lib/settlement/settle-on-view";
import { isTestRoom } from "@/lib/chain/test-room";
import { explorerTxUrl, txNetwork } from "@/lib/wallet/constants";
import { abbreviateClaim, teamIdentity } from "@/lib/team-identity";
import type { EntrySide } from "@/lib/types";
import { newNflClock } from "@/lib/nfl-clock";
import type { Metadata } from "next";
import { pageMeta, roomJsonLd, roomSummary } from "@/lib/seo";
import { siteUrl } from "@/lib/site";
import { JsonLd } from "@/components/seo/json-ld";
import { LockedChat } from "@/components/room/locked-chat";
import { PositionBar, type PositionProps } from "@/components/room/your-position";

// The heart of the product: a digital viewing centre, not a form. The stadium is the atmosphere (room-stage.tsx), the UI is
// the structure, and the crowd (chat + real match moments + reactions)
// makes the noise. Follows the app theme: a floodlit night game in dark
// mode, a sunlit afternoon in light (see .stadium-art in globals.css).
// Match moments are system rows inline in the feed — one live feed reads
// more naturally than two. Room Rules covers the "what do I need to know"
// job pinned messages would otherwise do.
// Stakes close at kickoff — mirrors the lock in join_room_with_stake().
function stakesAreClosed(match: { status: string; kickoffAt: string }): boolean {
  return match.status !== "scheduled" || +new Date(match.kickoffAt) <= Date.now();
}

/** Decided within the last week — a spectator's "you missed this" is only worth showing while it's fresh. */
function decidedRecently(at: string): boolean {
  return Date.now() - +new Date(at) < 7 * 24 * 60 * 60_000;
}

/** When the server drew this page (the room refreshes itself if it's shown later from the tab cache). */
function renderTime(): number {
  return Date.now();
}

// What a search result or shared link says about the room. Private rooms (and
// anything opened with an invite code) are never indexed; the share image is
// opengraph-image.tsx next to this file.
export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ roomId: string }>;
  searchParams: Promise<{ code?: string }>;
}): Promise<Metadata> {
  const { roomId } = await params;
  const { code } = await searchParams;
  let room = await getRoomById(roomId).catch(() => undefined);
  if (!room && code) {
    const byCode = await getRoomByInviteCode(code);
    if (byCode?.id === roomId) room = byCode;
  }
  const match = room ? await getMatchById(room.matchId).catch(() => undefined) : undefined;
  if (!room || !match) return { title: "Room not found", robots: { index: false } };
  const { title, description } = roomSummary(room, match);
  return pageMeta({ title, description, path: `/rooms/${room.id}`, picture: "own", noindex: room.visibility !== "public" || Boolean(code) || (await isTestRoom(room.id)) });
}

export default async function RoomPage({
  params,
  searchParams,
}: {
  params: Promise<{ roomId: string }>;
  searchParams: Promise<{ code?: string; side?: string }>;
}) {
  const { roomId } = await params;
  const { code, side } = await searchParams;
  // A private room is only visible to members — unless you arrived with its
  // invite code, which is exactly what the code is for.
  let room = await getRoomById(roomId);
  if (!room && code) {
    const byCode = await getRoomByInviteCode(code);
    if (byCode?.id === roomId) room = byCode;
  }
  const preselect: EntrySide | null = side === "yes" || side === "no" ? side : null;

  const match = room ? await getMatchById(room.matchId) : undefined;
  if (!room || !match) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-16 text-center md:px-6">
        <p className="font-display text-xl font-semibold text-foreground">Room not found</p>
        <p className="mt-2 text-body text-secondary">This room doesn&rsquo;t exist or was removed.</p>
        <Link href="/home" className="mt-6 inline-block text-body text-foreground hover:underline">
          ← Back home
        </Link>
      </main>
    );
  }

  // Everything about the room at once, instead of one read after another.
  const rest = Promise.all([
    getRoomCrowd(room.id),
    getMatchEventRows(match.id, match.status === "finished"),
    stakeCapCents(),
  ]);
  rest.catch(() => undefined); // awaited below; until then a failure isn't "unhandled"
  const [creator, myEntry, viewer, testRoom] = await Promise.all([getProfileById(room.creatorId), getMyEntryForRoom(room.id), getCurrentProfile(), isTestRoom(room.id)]);
  // Chat is for the people with money on it: the host and anyone who took a
  // side. Spectators (when the room allows them) read along; otherwise the
  // chat is blurred shut until they stake. The database enforces the same rule.
  const canChat = !!myEntry || viewer?.id === room.creatorId;
  const canReadChat = canChat || (room.visibility === "public" && room.allowSpectators);
  const stakesClosed = stakesAreClosed(match);
  const settled = room.status === "settled" || room.status === "refunded";
  const outcome = room.resolvedOutcome ?? null;
  const unfinished = room.status === "open" || room.status === "live";

  // Settle on view, after the response is sent: a room whose match has
  // started or ended gets its settlement pass right away, even between cron
  // runs, once every few seconds however many people open it. Idempotent, so
  // a concurrent cron run can't double-pay.
  if (unfinished && (match.status !== "scheduled" || outcome)) {
    after(() => settleOnView(room.id).then(() => undefined, () => undefined));
  }
  const [{ messages, rivals, log: messageLog, reactions }, eventRows, capCents] = await rest;
  // Player names from the line-ups, so moments can say who scored.
  const names = playerNames(eventRows);
  const teams = { home: teamIdentity(match.homeTeam).code, away: teamIdentity(match.awayTeam).code };
  const sport = sportOf(match);
  // NFL: the quarter is counted from the clock as rows go by; the chat carries the same state on live.
  const nflClock = sport === "nfl" ? newNflClock() : undefined;
  const moments = momentsFromRows(eventRows, room.id, { names, teams, sport, nfl: nflClock });
  // The match on one line under the stadium, with the room's pulse beneath it.
  const timeline = buildTimeline({
    sport: sportOf(match),
    kickoffAt: +new Date(match.kickoffAt),
    rows: eventRows,
    messageTimes: messageLog.map((m) => m.at),
    players: names,
  });
  const sides = Object.fromEntries(rivals.map((r) => [r.userId, r.side])) as Record<string, EntrySide>;
  const stakes = Object.fromEntries(rivals.map((r) => [r.userId, r.amountCents])) as Record<string, number>;
  // The stadium race, folded from the room's whole log — backers only.
  const race = raceFrom(messageLog.flatMap((m) => (sides[m.userId] ? [{ userId: m.userId, side: sides[m.userId], at: m.at }] : [])));
  const takeoverLines = race.takeovers.map((t, i) => ({
    id: `takeover-${i}`,
    roomId: room.id,
    userId: null,
    kind: "system" as const,
    body: encodeMoment(takeoverMoment(t.side)),
    createdAt: new Date(t.at).toISOString(),
  }));
  // Chat, match moments and takeovers in one feed, by time.
  const feed = [...messages, ...moments, ...takeoverLines].sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
  const claim = abbreviateClaim(room.prediction, match.homeTeam, match.awayTeam);
  // The tabs under the pool derive stats, momentum and line-ups from the
  // match's events themselves (and keep them live); the room's activity and
  // the overview facts come from here.
  const conditions = matchConditions(eventRows);
  const activity: ActivityItem[] = [
    ...rivals.map((r) => ({
      id: `entry-${r.userId}`,
      userId: r.userId,
      at: r.userId === room.creatorId ? +new Date(room.createdAt) : +new Date(r.createdAt),
      kind: r.userId === room.creatorId ? ("created" as const) : ("joined" as const),
      name: r.displayName,
      avatarUrl: r.avatarUrl,
      side: r.side,
      cents: r.amountCents,
    })),
    ...(stakesClosed ? [{ id: "locked", at: +new Date(match.kickoffAt), kind: "locked" as const }] : []),
    ...(outcome ? [{ id: "result", at: room.settledAt ? +new Date(room.settledAt) : +new Date(match.kickoffAt) + 1, kind: "result" as const, outcome, unopposed: (room.yesTotalCents ?? 0) === 0 || (room.noTotalCents ?? 0) === 0 }] : []),
  ];
  const sharePath = `/rooms/${room.id}${room.visibility === "private" ? `?code=${room.inviteCode}` : ""}`;
  // Your stake as a card to share (public rooms): on the position bar, the win moment and the result.
  const shareAs = myEntry && viewer && room.visibility === "public" && !testRoom ? { roomId: room.id, username: viewer.username } : undefined;
  // Your stake and what it'd win, live — only while the room is undecided.
  const position: PositionProps | null =
    myEntry && !outcome
      ? {
          side: myEntry.side,
          stakeCents: myEntry.amountCents,
          yesCents: room.yesTotalCents ?? 0,
          noCents: room.noTotalCents ?? 0,
          rivalyBps: room.feeBps ?? 0,
          hostBps: room.hostFeeBps ?? 0,
          locked: stakesClosed,
          shareAs,
        }
      : null;
  const feeTotalBps = (room.feeBps ?? 0) + (room.hostFeeBps ?? 0);
  const bpsPct = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
  // What one person can actually stake here: the room's own limit, or Rivaly's if that's lower.
  const maxStakeCents = capCents === null ? room.maxStakeCents : Math.min(room.maxStakeCents ?? capCents, capCents);
  const stakeLimitLabel = limitsLabel({ minCents: Math.max(MIN_STAKE_FLOOR_CENTS, room.minStakeCents), maxCents: maxStakeCents });

  return (
    <main className="min-h-[100dvh]">
      {room.visibility === "public" && <JsonLd data={roomJsonLd(room, match, siteUrl(`/rooms/${room.id}`))} />}
      {/* Realtime: re-renders only when the room, its entries or the match change. */}
      {unfinished && <RoomLive roomId={room.id} matchId={room.matchId} kickoffAt={match.kickoffAt} renderedAt={renderTime()} shared={!viewer} />}

      <div className="mx-auto max-w-5xl px-4 pb-10 md:px-6 md:pt-6">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-[1fr_340px] md:gap-6">
          <div className="flex min-w-0 flex-col gap-4">
            {/* The stadium with the match timeline attached underneath — one block. */}
            <div className="stadium-art">
              <RoomStage
                roomId={room.id}
                match={match}
                claim={claim}
                creator={creator ? { displayName: creator.displayName, username: creator.username, avatarUrl: creator.avatarUrl } : null}
                sharePath={sharePath}
                outcome={outcome}
                testRoom={testRoom}
                founders={room.founders === true}
                creatorSide={sides[room.creatorId] ?? null}
              />

              <MatchTimeline match={match} initial={timeline} />
            </div>
            {outcome && !testRoom && (
              <RoomResultReveal
                roomId={room.id}
                outcome={outcome}
                settled={settled}
                refunded={room.status === "refunded" || outcome === "void"}
                entry={myEntry}
                claim={claim}
                score={match.homeScore != null && match.awayScore != null ? `${match.status === "live" ? "Live" : "Full time"} · ${match.homeTeam} ${match.homeScore}–${match.awayScore} ${match.awayTeam}` : null}
                yesCents={room.yesTotalCents ?? 0}
                noCents={room.noTotalCents ?? 0}
                recent={decidedRecently(room.settledAt ?? match.kickoffAt)}
                sharePath={sharePath}
                shareAs={shareAs?.username}
                feeBps={(room.feeBps ?? 0) + (room.hostFeeBps ?? 0)}
              />
            )}
            {outcome && (
              <RoomResult
                outcome={outcome}
                settled={settled}
                refunded={room.status === "refunded" || outcome === "void"}
                matchStillLive={match.status === "live"}
                entry={myEntry}
                feeBps={(room.feeBps ?? 0) + (room.hostFeeBps ?? 0)}
                shareAs={shareAs}
              />
            )}

            <SideStands
              yesCents={room.yesTotalCents ?? 0}
              noCents={room.noTotalCents ?? 0}
              poolCents={room.poolTotalCents}
              rivals={rivals}
              mySide={myEntry?.side ?? null}
              myStakeCents={myEntry?.amountCents ?? null}
              outcome={outcome}
              open={!stakesClosed && !outcome}
              sharePath={sharePath}
              claim={claim}
            />

            {room.visibility === "public" && (room.status === "open" || room.status === "live") && (
              <RoomArenaCta
                room={{ id: room.id, prediction: room.prediction, matchId: room.matchId }}
                mySide={myEntry?.side ?? null}
                canQuote={room.status === "open"}
              />
            )}

            <RoomTabs
              chat={
                canReadChat ? (
                  <ChatComposer
                    roomId={room.id}
                    matchId={match.id}
                    initialMessages={feed}
                    initialReactions={reactions}
                    sides={sides}
                    stakes={stakes}
                    initialRace={race}
                    players={names}
                    teams={teams}
                    matchTeams={{ home: match.homeTeam, away: match.awayTeam }}
                    sport={sport}
                    nflClock={nflClock}
                    position={position ? <PositionBar {...position} /> : undefined}
                    readOnly={canChat ? undefined : { joinable: !stakesClosed && !outcome }}
                  />
                ) : (
                  <LockedChat joinable={!stakesClosed && !outcome} />
                )
              }
              match={match}
              sport={sportOf(match)}
              events={eventRows}
              roomId={room.id}
              activity={activity}
              overview={[
                { label: "Competition", value: match.competition },
                ...conditions,
                { label: "Stakes", value: stakeLimitLabel },
                { label: "Resolves via", value: room.settlementMode === "auto" ? room.resolutionSource : "Creator confirms after the match" },
                { label: "Settles", value: "Once the result is certain, after a 10-minute VAR window" },
                {
                  label: "Payouts",
                  // The room's own fee, frozen when it was created.
                  value:
                    feeTotalBps > 0
                      ? `Winners split the pool by stake, less ${bpsPct(feeTotalBps)} of the winnings (${bpsPct(room.feeBps ?? 0)} Rivaly, ${bpsPct(room.hostFeeBps ?? 0)} host)`
                      : "Winners split the whole pool by stake — no fee",
                },
                { label: "Room", value: room.visibility === "private" ? `Private · ${room.inviteCode}` : "Public" },
                ...(room.founders ? [{ label: "Type", value: "Founders room" }] : []),
                { label: "Rivals", value: String(room.participantCount) },
              ]}
            />
          </div>

          <aside className="flex flex-col gap-4 md:sticky md:top-[calc(var(--header-height)+16px)] md:self-start">
            {!outcome &&
              (stakesClosed ? (
                <div className="flex items-start gap-3 rounded-card bg-surface p-4 edge">
                  <span aria-hidden className="mt-0.5 text-yes-ink">
                    <svg viewBox="0 0 20 20" width="20" height="20" fill="none">
                      <rect x="4.5" y="8.5" width="11" height="8" rx="1.8" stroke="currentColor" strokeWidth="1.4" />
                      <path d="M7 8.5V6.3a3 3 0 0 1 6 0v2.2" stroke="currentColor" strokeWidth="1.4" />
                    </svg>
                  </span>
                  <div>
                    <p className="text-body font-semibold text-foreground">
                      {match.status === "live" ? "Kicked off — stakes locked" : "Stakes closed"}
                    </p>
                    <p className="mt-1 text-caption text-secondary">
                      {myEntry ? `You're in with ${formatMoney(myEntry.amountCents)} on ${myEntry.side.toUpperCase()}. ` : ""}
                      Settles as soon as the result is certain.
                    </p>
                    {myEntry?.stakeTxSignature && (
                      <a
                        href={explorerTxUrl(myEntry.stakeTxSignature)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hover-link mt-1 inline-block text-caption text-secondary underline underline-offset-2"
                      >
                        Verify your stake on {txNetwork(myEntry.stakeTxSignature)} ↗
                      </a>
                    )}
                  </div>
                </div>
              ) : myEntry ? (
                <JoinPanel
                  roomId={room.id}
                  minStakeCents={room.minStakeCents}
                  maxStakeCents={maxStakeCents}
                  initialEntry={myEntry.side}
                  returnPath={sharePath}
                />
              ) : (
                <RoomTakeSide
                  roomId={room.id}
                  minStakeCents={room.minStakeCents}
                  maxStakeCents={maxStakeCents}
                  returnPath={sharePath}
                  preselect={preselect}
                  canCall={room.visibility === "public"}
                  founders={room.founders === true}
                  pool={{ yesCents: room.yesTotalCents ?? 0, noCents: room.noTotalCents ?? 0, feeBps: room.feeBps ?? 0, hostFeeBps: room.hostFeeBps ?? 0 }}
                />
              ))}

          </aside>
        </div>
      </div>
    </main>
  );
}
