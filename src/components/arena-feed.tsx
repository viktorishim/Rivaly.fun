"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useCurrentUser } from "./current-user-provider";
import { RivalCharacter } from "./rival-character";
import { TeamCrest } from "./team-crest";
import { openAuthModal } from "@/lib/auth-modal-store";
import { useRealMatches } from "@/lib/use-real-matches";
import { reportContent, type ReportReason } from "@/lib/report";
import { ARENA_POST_FAILED, ARENA_POSTED, openArenaComposer, setComposerContext, type FailedDetail, type PostedDetail } from "@/lib/arena/composer-store";
import { Button } from "./ui/button";
import { LocalTime } from "./local-time";
import { ArenaCard, type CardActions } from "./arena/arena-cards";
import { ArenaMatchRooms } from "./arena/arena-match-rooms";
import { deletePost, fetchFeed, fetchMatchRooms, fetchPlayerNames, fetchRanked, setReaction, type FeedScope } from "@/lib/arena/data";
import { cachedView, lastPlace, loadView, rememberPlace, saveView, type FeedView } from "@/lib/arena/feed-cache";
import { canReplace, FEED_PAGE, lookDelay, onReturn, viewKey } from "@/lib/arena/feed-rules";
import type { FeedSeed } from "@/lib/arena/feed-seed";
import { useRetry } from "@/lib/use-retry";
import { LoadFailed } from "./empty-rooms";
import { ArenaRivals } from "./arena/arena-rivals";
import { useWideScreen } from "@/lib/use-wide-screen";
import { PinnedHeader } from "./arena/pinned-header";
import {
  appendPage,
  cursorOf,
  newerThan,
  newItemsLabel,
  reactionTarget,
  toggleReaction,
  type ArenaEmoji,
  type ArenaItem,
  type MatchRoom,
  type MomentItem,
  type PostItem,
} from "@/lib/arena/model";

const PAGE = FEED_PAGE;
const HEAD_CHECK_MS = 60_000;
const PRESENCE_MIN = 3; // "N here now" only when it's a real crowd

interface Face {
  name: string;
  avatar: string | null;
}

// The Arena's feed: everything real — big match moments, takes, calls,
// receipts, rooms heating up. Global is ranked for you (arena_ranked: your
// rivals, your rooms, what's catching fire, live matches first); Following
// and a single match's thread stay newest-first. New things don't shove the
// list around; they wait behind a "3 new · 1 goal" pill. It ends ("caught
// up") rather than looping.
//
// It opens on what it had (feed-cache.ts), where you were, and looks for more
// behind it; a feed that's shown is never blanked by a slow or failed request.
//
// How the feed is ranked: the mix is reshuffled as it gets old, so it stays
// fresh, head-to-head rivals rank highest, and posts drawing reactions right
// now rise.
/** `tabs`: the Arena's tab row, drawn at the top of the feed's pinned header. */
export function ArenaFeed({ tabs, seed = null }: { tabs?: React.ReactNode; seed?: FeedSeed | null } = {}) {
  const me = useCurrentUser();
  const wide = useWideScreen();
  const viewerId = me?.id ?? null;
  const { matches } = useRealMatches();
  const [back] = useState(() => lastPlace(viewerId));
  const [scope, setScope] = useState<FeedScope>(back?.scope ?? "global");
  const [matchId, setMatchId] = useState<string | null>(back?.matchId ?? null);
  const key = viewKey(viewerId, scope, matchId);
  const [view, setView] = useState<FeedView | null>(
    () => cachedView(key) ?? (seed && seed.viewerId === viewerId ? { key, items: seed.items, session: seed.session, served: seed.items.length, done: seed.items.length < PAGE, at: +new Date(seed.session.asOf) } : null),
  );
  // Rows only fade in when they arrive in front of you, not when the feed is simply back.
  const [openedFull] = useState(view !== null);
  // Switched to a feed we already have: it's there in the same tap.
  if (view?.key !== key) {
    const kept = cachedView(key);
    if (kept) setView(kept);
  }
  // Until the new one arrives, the last one stays on screen, dimmed.
  const waiting = view !== null && view.key !== key;
  const items = useMemo(() => view?.items ?? [], [view]);
  const done = view?.done ?? false;
  const setItems = useCallback((change: (cur: ArenaItem[]) => ArenaItem[]) => setView((v) => (v ? { ...v, items: change(v.items) } : v)), []);
  // Failures belong to the feed they happened on, not to the one you switch to.
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const failed = failedKey === key;
  const [moreFailedKey, setMoreFailedKey] = useState<string | null>(null);
  const moreFailed = moreFailedKey === key;
  const { attempt, retry } = useRetry(failed);
  const [fresh, setFresh] = useState<{ key: string; items: ArenaItem[] }>({ key, items: [] });
  const news = fresh.key === key ? fresh.items : [];
  const [names, setNames] = useState<Record<string, Record<number, string>>>({});
  const [matchRooms, setMatchRooms] = useState<Record<string, MatchRoom[]>>({});
  const [roomsFor, setRoomsFor] = useState<MomentItem | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: "error" | "info" } | null>(null);
  const [now] = useState(() => Date.now());
  const [here, setHere] = useState<{ count: number; faces: Face[] }>({ count: 0, faces: [] });
  const viewRef = useRef(view);
  const sentinel = useRef<HTMLDivElement>(null);
  const loadingMore = useRef(false);

  useEffect(() => {
    viewRef.current = view;
    if (view) saveView(view);
  }, [view]);

  // Back where you were. In the frame the feed first shows, so it never jumps.
  useLayoutEffect(() => {
    if (!back || back.y <= 0) return;
    const f = requestAnimationFrame(() => window.scrollTo(0, back.y));
    return () => cancelAnimationFrame(f);
  }, [back]);
  useEffect(() => {
    const keep = () => rememberPlace({ viewerId, scope, matchId, y: window.scrollY });
    window.addEventListener("scroll", keep, { passive: true });
    return () => window.removeEventListener("scroll", keep);
  }, [viewerId, scope, matchId]);

  // Anything new at the top? (Realtime nudges this; a slow timer backs it up
  // for things realtime can't see, like other people's stakes.)
  const looked = useRef(0);
  const checkHead = useCallback(async () => {
    looked.current = Date.now();
    try {
      const head = await fetchFeed({ scope, matchId, limit: PAGE });
      const v = viewRef.current;
      if (!v || v.key !== key) return;
      // Ranked: anything since the session began. Timeline: anything above the top.
      const since = v.session ? +new Date(v.session.asOf) : +new Date(v.items[0]?.at ?? 0);
      const found = newerThan(v.items, head).filter((i) => +new Date(i.at) >= since);
      if (found.length > 0) setFresh({ key, items: found });
    } catch {
      // The feed on screen stays; the next look tries again.
    }
  }, [scope, matchId, key]);

  // First page for this scope / match, or a check behind the one already here.
  useEffect(() => {
    let live = true;
    const shown = cachedView(key);
    const load = async (replacing: boolean) => {
      try {
        const v = await loadView(viewerId, scope, matchId);
        if (!live || (replacing && !canReplace(window.scrollY))) return;
        setView(v);
        setFresh({ key, items: [] });
        setMoreFailedKey(null);
        setFailedKey(null);
      } catch {
        if (live && !replacing) setFailedKey(key);
      }
    };
    const next = shown ? onReturn(Date.now() - shown.at, window.scrollY) : "load";
    if (next === "load") void load(false);
    else if (next === "replace") void load(true);
    else if (next === "look") void checkHead();
    return () => {
      live = false;
    };
  }, [key, viewerId, scope, matchId, attempt, checkHead]);

  // Scorer names for whatever moments are on screen.
  useEffect(() => {
    const ids = [...new Set(items.filter((i): i is MomentItem => i.kind === "moment").map((i) => i.match.id))].filter((id) => !(id in names));
    if (ids.length === 0) return;
    void fetchPlayerNames(ids).then((n) => setNames((prev) => ({ ...prev, ...n })));
  }, [items, names]);

  // Rooms on those matches, so a moment can say which rooms it just decided.
  useEffect(() => {
    const ids = [...new Set(items.filter((i): i is MomentItem => i.kind === "moment" && i.rooms > 0).map((i) => i.match.id))].filter((id) => !(id in matchRooms));
    if (ids.length === 0) return;
    void fetchMatchRooms(ids).then((r) => setMatchRooms((prev) => ({ ...prev, ...r })));
  }, [items, matchRooms]);

  // On a timer, and as soon as you're back on the tab or back online.
  const lookRef = useRef(checkHead);
  useEffect(() => {
    lookRef.current = checkHead;
  }, [checkHead]);
  useEffect(() => {
    const look = () => document.visibilityState === "visible" && void lookRef.current();
    const back = () => Date.now() - looked.current > 30_000 && look();
    const t = setInterval(look, HEAD_CHECK_MS);
    document.addEventListener("visibilitychange", back);
    window.addEventListener("online", look);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("online", look);
    };
  }, []);

  const myName = me?.displayName ?? null;
  const myAvatar = me?.avatarUrl ?? null;
  // One channel: real presence ("N here now") + a nudge when something lands.
  useEffect(() => {
    const supabase = createClient();
    const key = viewerId ?? `guest-${Math.random().toString(36).slice(2)}`;
    let nudge: ReturnType<typeof setTimeout> | null = null;
    const soon = () => {
      if (nudge || document.visibilityState !== "visible") return;
      nudge = setTimeout(() => {
        nudge = null;
        void lookRef.current();
      }, lookDelay(Date.now() - looked.current));
    };
    const channel = supabase
      .channel("arena", { config: { private: true, presence: { key } } })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "posts" }, soon)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "match_events", filter: "action=in.(goal,game_finalised,touchdown,field_goal)" }, soon)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "rooms", filter: "status=eq.settled" }, soon)
      .on("presence", { event: "sync" }, () => {
        const state = channel.presenceState<{ name?: string; avatar?: string | null }>();
        const faces: Face[] = [];
        for (const metas of Object.values(state)) {
          const m = metas[0];
          if (m?.name) faces.push({ name: m.name, avatar: m.avatar ?? null });
        }
        setHere({ count: Object.keys(state).length, faces });
      });
    channel.subscribe((status) => {
      if (status === "SUBSCRIBED") void channel.track(myName ? { name: myName, avatar: myAvatar } : {});
    });
    return () => {
      if (nudge) clearTimeout(nudge);
      void supabase.removeChannel(channel);
    };
  }, [viewerId, myName, myAvatar]);

  // Infinite scroll, to a real end.
  useEffect(() => {
    const el = sentinel.current;
    if (!el || done || waiting || moreFailed) return;
    const io = new IntersectionObserver(
      async ([e]) => {
        const v = viewRef.current;
        if (!e?.isIntersecting || loadingMore.current || !v || v.key !== key) return;
        const before = cursorOf(v.items);
        if (!before) return;
        loadingMore.current = true;
        try {
          const page = v.session ? await fetchRanked(v.session, v.served, PAGE) : await fetchFeed({ scope, matchId, before, limit: PAGE });
          setView((cur) =>
            // Only onto the list it was asked for (it may have been swapped meanwhile).
            cur && cur.key === v.key && cur.session === v.session && cur.served === v.served
              ? { ...cur, items: appendPage(cur.items, page), served: cur.served + page.length, done: page.length < PAGE }
              : cur,
          );
        } catch {
          setMoreFailedKey(key);
        } finally {
          loadingMore.current = false;
        }
      },
      { rootMargin: "600px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [done, waiting, moreFailed, key, scope, matchId, view?.served]);
  // Back online: carry on from where it stopped.
  useEffect(() => {
    if (!moreFailed) return;
    const again = () => setMoreFailedKey(null);
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [moreFailed]);

  // The composer is app-wide (arena-composer-host.tsx). From here it opens
  // already about the match you're filtered to, or the moment you tapped.
  const openComposer = useCallback(
    (moment: MomentItem | null = null) => {
      if (!me) {
        openAuthModal({ next: "/arena" });
        return;
      }
      openArenaComposer(moment ? { moment } : {});
    },
    [me],
  );
  useEffect(() => {
    setComposerContext({ matchId });
    return () => setComposerContext({ matchId: null });
  }, [matchId]);
  // What gets posted — from here or anywhere — shows at the top at once, and
  // comes off again if the save is refused (the host puts the text back).
  useEffect(() => {
    const posted = (e: Event) => {
      const item = (e as CustomEvent<PostedDetail>).detail.item;
      // A reply bumps its post's count; a post goes on top.
      if (item.parentId) setItems((cur) => cur.map((i) => ((i.kind === "post" || i.kind === "receipt") && i.id === item.parentId ? { ...i, replies: i.replies + 1 } : i)));
      else setItems((cur) => (cur.some((i) => i.kind === "post" && i.id === item.id) ? cur : [item, ...cur]));
    };
    const failed = (e: Event) => {
      const id = (e as CustomEvent<FailedDetail>).detail.id;
      setItems((cur) => cur.filter((i) => !(i.kind === "post" && i.id === id)));
    };
    window.addEventListener(ARENA_POSTED, posted);
    window.addEventListener(ARENA_POST_FAILED, failed);
    return () => {
      window.removeEventListener(ARENA_POSTED, posted);
      window.removeEventListener(ARENA_POST_FAILED, failed);
    };
  }, [setItems]);

  function showFresh() {
    setItems((cur) => [...newerThan(cur, news), ...cur]);
    setFresh({ key, items: [] });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const flash = (text: string, tone: "error" | "info" = "error") => {
    setNotice({ text, tone });
    setTimeout(() => setNotice(null), 4000);
  };

  const actions: CardActions = useMemo(
    () => ({
      viewerId,
      names,
      rooms: matchRooms,
      onRooms: (m) => setRoomsFor(m),
      onMatch: (id) => {
        setMatchId(id);
        window.scrollTo({ top: 0, behavior: "smooth" });
      },
      onTake: (m) => openComposer(m),
      onReply: (item) => {
        if (!me) {
          openAuthModal({ next: "/arena" });
          return;
        }
        openArenaComposer({ replyTo: { id: item.id, name: item.author.name, username: item.author.username, body: item.body } });
      },
      onReact: (item: ArenaItem, emoji: ArenaEmoji) => {
        if (!me) {
          openAuthModal({ next: "/arena" });
          return;
        }
        const target = reactionTarget(item);
        if (!target) return;
        const on = !item.mine.includes(emoji);
        const flip = (list: ArenaItem[]) => list.map((i) => (i.kind === item.kind && i.id === item.id ? toggleReaction(i, emoji) : i));
        setItems(flip);
        void setReaction(target, emoji, on).then((ok) => !ok && setItems(flip));
      },
      onSignIn: () => openAuthModal({ next: "/arena" }),
      onReport: (item: PostItem, reason: ReportReason) => {
        // Gone for you now (and a receipt of the same post with it).
        setItems((cur) => cur.filter((i) => !((i.kind === "post" || i.kind === "receipt") && i.id === item.id)));
        flash("Reported. You won't see that post again.", "info");
        void reportContent("post", item.id, reason).then((err) => err && flash(err));
      },
      onDelete: async (item: PostItem) => {
        setItems((cur) => cur.filter((i) => !(i.kind === "post" && i.id === item.id)));
        if (!(await deletePost(item.id))) {
          setItems((cur) => [item, ...cur].sort((a, b) => +new Date(b.at) - +new Date(a.at)));
          flash("Couldn't delete — try again.");
        }
      },
    }),
    [viewerId, names, matchRooms, me, openComposer, setItems],
  );

  const live = matches.filter((m) => m.status === "live");
  const upcoming = matches.filter((m) => m.status === "scheduled" && +new Date(m.kickoffAt) - now < 12 * 3600_000).slice(0, 6);
  const chips = [...live, ...upcoming];
  const filtered = matchId ? matches.find((m) => m.id === matchId) : null;

  return (
    <div>
      <PinnedHeader>
        {tabs}
        {/* One filter row: whose posts (a quiet switch, not a second row of
            underlined tabs), then the live and upcoming matches. Scrolls sideways on phones. */}
        <div className="no-scrollbar -mx-4 flex items-center gap-2 overflow-x-auto px-4 md:mx-0 md:px-0">
          <div role="radiogroup" aria-label="Whose posts" className="inline-flex shrink-0 rounded-control bg-surface p-1 edge">
            {(["global", "following"] as const).map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={scope === s}
                onClick={() => {
                  if (s === "following" && !me) return openAuthModal({ next: "/arena" });
                  if (s !== scope && window.scrollY > 200) window.scrollTo({ top: 0 });
                  setScope(s);
                }}
                className={`h-7 rounded-tag px-3 text-label font-medium transition-[background-color,color] duration-150 ease-out ${scope === s ? "bg-surface-3 text-foreground" : "text-secondary hover:text-foreground"}`}
              >
                {s === "global" ? "Everyone" : "Following"}
              </button>
            ))}
          </div>
          {chips.length > 0 && (
            <>
              <MatchChipButton active={!matchId} onClick={() => setMatchId(null)}>
                All matches
              </MatchChipButton>
              {chips.map((m) => (
                <MatchChipButton key={m.id} active={matchId === m.id} onClick={() => setMatchId(matchId === m.id ? null : m.id)}>
                  <TeamCrest name={m.homeTeam} size={16} />
                  <span className="max-w-[9rem] truncate">
                    {m.homeTeam} v {m.awayTeam}
                  </span>
                  {m.status === "live" ? (
                    <span className="tabular-nums text-caption font-bold text-money-ink">
                      {m.homeScore ?? 0}–{m.awayScore ?? 0}
                    </span>
                  ) : (
                    <span className="tabular-nums text-caption text-secondary"><LocalTime iso={m.kickoffAt} /></span>
                  )}
                </MatchChipButton>
              ))}
            </>
          )}
        </div>
      </PinnedHeader>
      {here.count >= PRESENCE_MIN && (
        <div className="mt-3 flex items-center gap-2 text-label text-secondary" aria-live="polite">
          <span className="flex -space-x-1.5">
            {here.faces.slice(0, 3).map((f, i) => (
              <span key={i} className="rounded-full ring-2 ring-background">
                <RivalCharacter name={f.name} imageUrl={f.avatar} size={20} />
              </span>
            ))}
          </span>
          <span>
            <span className="font-semibold text-foreground">{here.count}</span> here now
          </span>
        </div>
      )}

      {filtered === undefined && matchId && (
        <button type="button" onClick={() => setMatchId(null)} className="mt-3 text-label text-secondary underline">
          Showing one match · show everything
        </button>
      )}

      {/* On wide screens the same rivals sit in Arena's right-hand column instead (arena-screen.tsx). */}
      {!wide && <div className="xl:hidden"><ArenaRivals /></div>}

      {notice && <p className={`mt-3 text-center text-label font-semibold ${notice.tone === "error" ? "text-no-ink" : "text-secondary"}`}>{notice.text}</p>}

      {news.length > 0 && (
        <div className="sticky top-[calc(72px+env(safe-area-inset-top))] z-10 mt-3 flex justify-center md:top-[88px]">
          <button
            type="button"
            onClick={showFresh}
            className="rounded-full px-4 py-2 text-label font-bold text-white shadow-pop [animation:fade-in-up_200ms_ease-out_both]"
            style={{ background: "var(--yes)" }}
          >
            ↑ {newItemsLabel(news)}
          </button>
        </div>
      )}

      <div className="-mx-4 mt-4 border-y border-divider md:mx-0 md:overflow-hidden md:rounded-card md:border">
        {/* The composer is the feed's first row, like X: one surface, not a box above a box. */}
        <button
          type="button"
          onClick={() => openComposer(null)}
          className="flex w-full items-center gap-3 border-b border-divider px-4 py-4 text-left transition-colors hover:bg-foreground/[0.02]"
        >
          {me ? <RivalCharacter name={me.displayName} imageUrl={me.avatarUrl} size={40} /> : <span className="h-10 w-10 shrink-0 rounded-full bg-foreground/10" />}
          <span className="flex-1 text-body-lg text-tertiary">{me ? "What's your call?" : "Sign in to make a call"}</span>
          <span className="rounded-full bg-yes px-4 py-1.5 text-label font-semibold text-white">Post</span>
        </button>
        {view === null && !failed && <Skeleton />}
        {(view === null || waiting) && failed && <LoadFailed what="feed" onRetry={retry} />}
        {view !== null && !waiting && items.length === 0 && (
          <div className="px-6 py-14 text-center">
            <p className="font-display text-lg font-bold text-foreground">{scope === "following" ? "Your circle is quiet" : "Quiet for now"}</p>
            <p className="mt-1 text-body text-secondary">
              {scope === "following"
                ? "Follow a few rivals and their calls, stakes and wins land here."
                : "When matches kick off, every goal lands here. Be the first to make a call."}
            </p>
          </div>
        )}
        <div className={`divide-y divide-divider transition-opacity duration-150 ease-out ${waiting ? "pointer-events-none opacity-40" : ""}`} aria-busy={waiting} hidden={waiting && failed}>
          {items.map((item) => (
            <div key={`${item.kind}:${item.id}`} className={openedFull ? undefined : "chat-row-enter"}>
              <ArenaCard item={item} actions={actions} />
            </div>
          ))}
        </div>
        {moreFailed && !waiting && (
          <div className="flex justify-center py-6">
            <Button variant="secondary" size="md" onClick={() => setMoreFailedKey(null)}>
              Couldn&apos;t load more. Try again
            </Button>
          </div>
        )}
        {!done && !waiting && !moreFailed && items.length > 0 && (
          <div ref={sentinel} className="flex justify-center py-6">
            <span className="h-5 w-5 animate-spin rounded-full border-2 border-t-transparent" style={{ borderColor: "var(--line-strong)", borderTopColor: "transparent" }} aria-label="Loading more" />
          </div>
        )}
      </div>

      {done && !waiting && items.length > 0 && (
        <div className="flex flex-col items-center gap-3 py-12 text-center">
          <p className="text-body text-secondary">You&rsquo;re caught up.</p>
          <button onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })} className="rounded-full px-4 py-2 text-body text-foreground edge-strong">
            Back to top ↑
          </button>
        </div>
      )}

      <ArenaMatchRooms moment={roomsFor} rooms={roomsFor ? (matchRooms[roomsFor.match.id] ?? []) : []} onClose={() => setRoomsFor(null)} />
    </div>
  );
}

function MatchChipButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-label font-medium transition-[transform,background-color,color] duration-100 active:scale-[0.97] ${active ? "bg-foreground text-background" : "text-secondary edge hover:text-foreground"}`}
    >
      {children}
    </button>
  );
}

function Skeleton() {
  return (
    <div className="divide-y divide-divider">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex gap-3 px-4 py-4">
          <span className="h-10 w-10 shrink-0 skeleton rounded-full bg-foreground/5" />
          <div className="flex-1 space-y-2">
            <span className="block h-3 w-1/3 skeleton rounded bg-foreground/5" />
            <span className="block h-3 w-4/5 skeleton rounded bg-foreground/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

