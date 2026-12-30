"use client";

import { HolderName } from "@/components/holders/holder-coin";
import { withRef } from "@/lib/referral";
import { IntentLink } from "@/components/intent-link";
import { memo, useState } from "react";
import { useRouter } from "next/navigation";
import { useViewOnScreen } from "@/lib/arena/use-view";
import { formatMoney } from "@/lib/mock-data";
import { TeamCrest } from "@/components/team-crest";
import { RivalCharacter } from "@/components/rival-character";
import { Photo } from "@/components/chat-thread";
import { LocalTime } from "@/components/local-time";
import { BottomSheet } from "@/components/bottom-sheet";
import { ReportReasons } from "@/components/report-reasons";
import type { ReportReason } from "@/lib/report";
import { LeagueMark } from "@/components/league-mark";
import { SplitBar } from "@/components/split-bar";
import { siteUrl } from "@/lib/site";
import {
  ARENA_EMOJI,
  ago,
  compactCount,
  isNfl,
  momentHeadline,
  decidedBy,
  opposite,
  sideShare,
  type ArenaAuthor,
  type ArenaEmoji,
  type ArenaItem,
  type ArenaMatch,
  type ArenaRoom,
  type EntryItem,
  type HotItem,
  type MomentItem,
  type MatchRoom,
  type MomentTone,
  type PostItem,
  type ReceiptItem,
  type SettledItem,
  type Side,
} from "@/lib/arena/model";

export interface CardActions {
  onReact: (item: ArenaItem, emoji: ArenaEmoji) => void;
  onTake: (moment: MomentItem) => void;
  onMatch: (matchId: string) => void;
  onDelete?: (item: PostItem) => void;
  /** Report someone else's post (it disappears for you at once). Signed out: undefined → asks to sign in. */
  onReport?: (item: PostItem, reason: ReportReason) => void;
  /** Called instead of reporting when nobody is signed in. */
  onSignIn?: () => void;
  /** Reply to a post (opens the composer in reply mode). */
  onReply?: (item: PostItem | ReceiptItem) => void;
  viewerId: string | null;
  names: Record<string, Record<number, string>>;
  /** Public rooms per match, for "decided by this goal" on moments. */
  rooms?: Record<string, MatchRoom[]>;
  onRooms?: (moment: MomentItem) => void;
}

const SIDE_COLOR: Record<Side, string> = { yes: "var(--yes-ink)", no: "var(--no-ink)" };
const TONE: Record<MomentTone, string> = { goal: "var(--rival-green)", card: "var(--no)", var: "var(--warning)", whistle: "var(--foreground)" };

// Redrawn only when its own item changes, so a reaction or a new page doesn't redraw a long feed.
export const ArenaCard = memo(function ArenaCard({ item, actions }: { item: ArenaItem; actions: CardActions }) {
  switch (item.kind) {
    case "moment":
      return <MomentCard item={item} actions={actions} />;
    case "post":
      return <PostCard item={item} actions={actions} />;
    case "receipt":
      return <ReceiptCard item={item} actions={actions} />;
    case "entry":
      return <EntryCard item={item} actions={actions} />;
    case "settled":
      return <SettledCard item={item} />;
    case "hot":
      return <HotCard item={item} />;
  }
});

// ── Pieces ────────────────────────────────────────────────────────────

function Who({ author, at, extra }: { author: ArenaAuthor; at: string; extra?: React.ReactNode }) {
  const name = (
    <span className="truncate font-semibold text-foreground"><HolderName of={author.id}>{author.name}</HolderName></span>
  );
  return (
    <div className="flex min-w-0 items-baseline gap-1.5 text-body leading-tight">
      {author.username ? (
        <IntentLink href={`/profile/${author.username}`} className="min-w-0 truncate hover:underline">
          {name}
        </IntentLink>
      ) : (
        name
      )}
      {author.username && <span className="hidden truncate text-secondary sm:inline">@{author.username}</span>}
      <span suppressHydrationWarning className="shrink-0 text-secondary">· {ago(at)}</span>
      {extra}
    </div>
  );
}

function Face({ author, size = 40 }: { author: ArenaAuthor; size?: number }) {
  const face = <RivalCharacter name={author.name} imageUrl={author.avatar} size={size} />;
  return author.username ? (
    <IntentLink href={`/profile/${author.username}`} className="shrink-0" aria-label={author.name}>
      {face}
    </IntentLink>
  ) : (
    <span className="shrink-0">{face}</span>
  );
}

function MatchTag({ match, onMatch }: { match: ArenaMatch; onMatch: (id: string) => void }) {
  const live = match.status === "live";
  return (
    <button
      type="button"
      onClick={() => onMatch(match.id)}
      className="inline-flex max-w-full items-center gap-1.5 rounded-full py-0.5 pl-0.5 pr-3 text-caption text-secondary edge transition-colors hover:text-foreground"
    >
      <TeamCrest name={match.home} size={16} />
      <span className="truncate">
        {match.home} v {match.away}
      </span>
      {live && <span className="tabular-nums text-micro font-bold uppercase text-money-ink">Live</span>}
    </button>
  );
}

function Reactions({ item, onReact }: { item: ArenaItem; onReact: CardActions["onReact"] }) {
  const [open, setOpen] = useState(false);
  const shown = ARENA_EMOJI.filter((e) => (item.reactions[e] ?? 0) > 0);
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
      {shown.map((e) => {
        const mine = item.mine.includes(e);
        return (
          <button
            key={e}
            type="button"
            onClick={() => onReact(item, e)}
            aria-pressed={mine}
            className={`flex h-7 items-center gap-1 rounded-full px-2 text-label outline outline-1 -outline-offset-1 transition-colors duration-100 ${mine ? "bg-yes-tint text-foreground outline-yes" : "text-secondary outline-line-strong"}`}
          >
            <span>{e}</span>
            <span className="tabular-nums text-caption ">{item.reactions[e]}</span>
          </button>
        );
      })}
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-label="React"
          aria-expanded={open}
          className="flex h-7 w-7 items-center justify-center rounded-full text-secondary edge transition-colors hover:text-foreground"
        >
          <svg width="15" height="15" viewBox="0 0 20 20" aria-hidden>
            <circle cx="10" cy="10" r="7.5" stroke="currentColor" strokeWidth="1.6" fill="none" />
            <circle cx="7.4" cy="8.4" r="1" fill="currentColor" />
            <circle cx="12.6" cy="8.4" r="1" fill="currentColor" />
            <path d="M6.8 12c.8 1.2 1.9 1.8 3.2 1.8s2.4-.6 3.2-1.8" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" />
          </svg>
        </button>
        {open && (
          <div className="absolute bottom-9 left-0 z-10 flex gap-0.5 rounded-full bg-surface-elevated p-1 shadow-pop edge [animation:fade-in-up_140ms_ease-out_both]">
            {ARENA_EMOJI.map((e) => (
              <button
                key={e}
                type="button"
                onClick={() => {
                  onReact(item, e);
                  setOpen(false);
                }}
                aria-label={`React ${e}`}
                className="flex h-9 w-9 items-center justify-center rounded-full text-xl transition-transform duration-150 hover:bg-foreground/10 active:scale-90"
              >
                {e}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The room a post points at. A call or an entry has a side (the author staked
 * it), so the challenge is "Fade it"; a quote has no side, so it's an open
 * door — join either end.
 */
function CallSlip({ room, side, amount, authorId, viewerId }: { room: ArenaRoom; side: Side | null; amount?: number; authorId: string; viewerId: string | null }) {
  const yesShare = sideShare(room, "yes");
  const open = room.status === "open";
  const own = viewerId === authorId;
  return (
    <div className="mt-3 overflow-hidden rounded-card edge">
      <IntentLink href={`/rooms/${room.id}`} className="block px-4 pb-4 pt-3 transition-colors hover:bg-foreground/[0.03]">
        <div className="flex items-center gap-2 text-caption">
          {side ? (
            <span className="font-semibold" style={{ color: SIDE_COLOR[side] }}>
              Backing {side.toUpperCase()}
              {amount !== undefined && <span className="tabular-nums"> · {formatMoney(amount)}</span>}
            </span>
          ) : (
            <span className="font-semibold text-secondary">Open room</span>
          )}
          <span className="ml-auto tabular-nums text-secondary">
            {formatMoney(room.pool)} pool · {room.participants} in
          </span>
        </div>
        <p className="mt-1 text-body-lg font-semibold leading-snug text-foreground">{room.prediction}</p>
        <div className="mt-3">
          <SplitBar leftPct={Math.round(yesShare * 100)} leftLabel="Yes" rightLabel="No" />
        </div>
      </IntentLink>
      {open && side && !own && (
        <div className="grid grid-cols-2 border-t border-line">
          <IntentLink
            href={`/rooms/${room.id}?side=${opposite(side)}`}
            className="flex h-11 items-center justify-center gap-1.5 text-body font-bold transition-colors hover:bg-foreground/[0.04]"
            style={{ color: SIDE_COLOR[opposite(side)] }}
          >
            Fade it
            <span className="tabular-nums text-caption font-semibold uppercase opacity-80">· {opposite(side)}</span>
          </IntentLink>
          <IntentLink
            href={`/rooms/${room.id}?side=${side}`}
            className="flex h-11 items-center justify-center gap-1.5 border-l border-line text-body font-semibold text-foreground transition-colors hover:bg-foreground/[0.04]"
          >
            Back it
          </IntentLink>
        </div>
      )}
      {open && !side && (
        <div className="grid grid-cols-2 border-t border-line">
          {(["yes", "no"] as const).map((s, i) => (
            <IntentLink
              key={s}
              href={`/rooms/${room.id}?side=${s}`}
              className={`flex h-11 items-center justify-center gap-1.5 text-body font-bold transition-colors hover:bg-foreground/[0.04] ${i ? "border-l border-line" : ""}`}
              style={{ color: SIDE_COLOR[s] }}
            >
              Join {s.toUpperCase()}
            </IntentLink>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Every feed row shares one grid: a 40px gutter (face, or a bare glyph for
 * system rows) and a text column, so everything in the feed lines up on the
 * same left edge. `context` is the small line above, X's "reposted" slot:
 * what kind of row this is, as a glyph in the gutter and secondary text.
 */
function Row({
  face,
  children,
  onOpen,
  openHref,
  rowRef,
  context,
}: {
  face: React.ReactNode;
  children: React.ReactNode;
  onOpen?: () => void;
  /** Where onOpen goes: fetched as the finger lands, so it's on its way before the tap ends. */
  openHref?: string;
  rowRef?: (el: HTMLElement | null) => void;
  context?: React.ReactNode;
}) {
  const router = useRouter();
  return (
    <article
      ref={rowRef}
      onPointerDown={openHref ? () => router.prefetch(openHref) : undefined}
      onClick={
        onOpen
          ? (e) => {
              // Like X: tap a post to open it — except on its links, buttons and media.
              if ((e.target as HTMLElement).closest("a,button,video,textarea,input")) return;
              if (window.getSelection()?.toString()) return;
              onOpen();
            }
          : undefined
      }
      className={`px-4 py-4 ${onOpen ? "cursor-pointer transition-colors hover:bg-foreground/[0.02]" : ""}`}
    >
      {context}
      <div className="flex gap-3">
        {face}
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </article>
  );
}

const GLYPH = {
  check: "M4.5 10.5 8 14l7.5-8",
  miss: "M6 6l8 8M14 6l-8 8",
  trophy: "M6.5 3.5h7v3.5a3.5 3.5 0 0 1-7 0V3.5ZM10 10.5V14M7 16.5h6M6.5 5H4a2.5 2.5 0 0 0 2.6 3M13.5 5H16a2.5 2.5 0 0 1-2.6 3",
  flame: "M10 17a5 5 0 0 0 5-5c0-3.2-2.6-4.6-3.2-8.2C9.6 5.4 8.3 7.4 8.3 9.6 7.2 9 6.8 8 6.8 7 5.6 8.4 5 10 5 12a5 5 0 0 0 5 5Z",
};

/** The context line: a bare glyph right-aligned in the 40px gutter, then the words. */
function Context({ glyph, color, children }: { glyph: keyof typeof GLYPH; color?: string; children: React.ReactNode }) {
  return (
    <div className="mb-1.5 flex items-center gap-3 text-label text-secondary">
      <span className="flex w-10 shrink-0 justify-end" style={{ color: color ?? "var(--text-secondary)" }}>
        <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden>
          <path d={GLYPH[glyph]} stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      <span className="min-w-0 truncate">{children}</span>
    </div>
  );
}

/** An empty 40px gutter, for system rows whose glyph sits on the context line. */
const Gutter = () => <span className="w-10 shrink-0" aria-hidden />;

// ── The ⋯ menu on a post: Delete yours, Report anyone else's ──────────

function PostMenu({ item, own, actions }: { item: PostItem; own: boolean; actions: CardActions }) {
  const [open, setOpen] = useState(false);
  if (own ? !actions.onDelete : !actions.onReport && !actions.onSignIn) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => (own || actions.viewerId ? setOpen(true) : actions.onSignIn?.())}
        aria-label="Post options"
        className="-my-1 ml-auto flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-secondary transition-colors hover:bg-foreground/10 hover:text-foreground"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
          <circle cx="3.5" cy="8" r="1.3" fill="currentColor" />
          <circle cx="8" cy="8" r="1.3" fill="currentColor" />
          <circle cx="12.5" cy="8" r="1.3" fill="currentColor" />
        </svg>
      </button>
      {/* The sheet lives inside the post's row: keep its taps from opening the post. */}
      <div onClick={(e) => e.stopPropagation()}>
        <BottomSheet open={open} onClose={() => setOpen(false)} title={own ? "Your post" : "Report post"}>
          {own ? (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                actions.onDelete?.(item);
              }}
              className="flex h-12 w-full items-center justify-center rounded-card bg-surface text-body font-semibold text-no-ink edge"
            >
              Delete post
            </button>
          ) : (
            <ReportReasons
              onPick={(reason) => {
                setOpen(false);
                actions.onReport?.(item, reason);
              }}
            />
          )}
        </BottomSheet>
      </div>
    </>
  );
}

// ── The X-style action row on every post ─────────────────────────────

const ICON = {
  reply: "M3.5 5.5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-3.5 3v-3h0a2 2 0 0 1-2-2v-6Z",
  views: "M4 16V10M8 16V6M12 16v-4M16 16V4",
  share: "M10 3v10M6 7l4-4 4 4M4 12v3.5A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5V12",
};

function Glyph({ d }: { d: string }) {
  return (
    <svg width="17" height="17" viewBox="0 0 20 20" aria-hidden>
      <path d={d} stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PostActions({ item, actions, showViews = true }: { item: PostItem | ReceiptItem; actions: CardActions; showViews?: boolean }) {
  return (
    <div className="-ml-2 mt-2 flex max-w-md items-center justify-between text-secondary">
      <button
        type="button"
        onClick={() => actions.onReply?.(item)}
        aria-label={item.replies ? `Reply, ${item.replies} replies` : "Reply"}
        className="group flex h-8 items-center gap-1 rounded-full px-2 text-label transition-colors hover:text-yes-ink"
      >
        <span className="flex h-8 w-8 items-center justify-center rounded-full transition-colors group-hover:bg-yes/10">
          <Glyph d={ICON.reply} />
        </span>
        {item.replies > 0 && <span className="tabular-nums">{compactCount(item.replies)}</span>}
      </button>
      <ReactButton item={item} onReact={actions.onReact} />
      {showViews ? (
        <span className="flex h-8 items-center gap-1 px-2 text-label" aria-label={`${item.views} views`} title="Views">
          <span className="flex h-8 w-8 items-center justify-center">
            <Glyph d={ICON.views} />
          </span>
          {item.views > 0 && <span className="tabular-nums">{compactCount(item.views)}</span>}
        </span>
      ) : (
        <span className="w-12" />
      )}
      <ShareLink id={item.id} />
    </div>
  );
}

/** Reactions, compact: your emoji (or the top ones) and the total; tap for all five. */
function ReactButton({ item, onReact }: { item: ArenaItem; onReact: CardActions["onReact"] }) {
  const [open, setOpen] = useState(false);
  const total = ARENA_EMOJI.reduce((n, e) => n + (item.reactions[e] ?? 0), 0);
  const top = [...ARENA_EMOJI]
    .filter((e) => (item.reactions[e] ?? 0) > 0)
    .sort((a, b) => (item.reactions[b] ?? 0) - (item.reactions[a] ?? 0))
    .slice(0, 2);
  const mine = item.mine.length > 0;
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label="React"
        aria-expanded={open}
        className="group flex h-8 items-center gap-1 rounded-full px-2 text-label transition-colors"
        style={{ color: mine ? "var(--yes)" : undefined }}
      >
        <span className="flex h-8 min-w-8 items-center justify-center rounded-full px-1 transition-colors group-hover:bg-foreground/10">
          {top.length > 0 ? (
            <span className="flex text-body leading-none">
              {(mine ? item.mine.slice(0, 1) : top).map((e) => (
                <span key={e}>{e}</span>
              ))}
            </span>
          ) : (
            <svg width="17" height="17" viewBox="0 0 20 20" aria-hidden>
              <circle cx="10" cy="10" r="7.5" stroke="currentColor" strokeWidth="1.6" fill="none" />
              <circle cx="7.4" cy="8.4" r="1" fill="currentColor" />
              <circle cx="12.6" cy="8.4" r="1" fill="currentColor" />
              <path d="M6.8 12c.8 1.2 1.9 1.8 3.2 1.8s2.4-.6 3.2-1.8" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" />
            </svg>
          )}
        </span>
        {total > 0 && <span className="tabular-nums">{compactCount(total)}</span>}
      </button>
      {open && (
        <div className="absolute bottom-10 left-1/2 z-10 flex -translate-x-1/2 gap-0.5 rounded-full bg-surface-elevated p-1 shadow-pop edge [animation:fade-in-up_140ms_ease-out_both]">
          {ARENA_EMOJI.map((e) => {
            const on = item.mine.includes(e);
            return (
              <button
                key={e}
                type="button"
                onClick={() => {
                  onReact(item, e);
                  setOpen(false);
                }}
                aria-label={`React ${e}`}
                aria-pressed={on}
                className="flex h-10 min-w-10 flex-col items-center justify-center rounded-full px-1 transition-transform duration-150 hover:bg-foreground/10 active:scale-90"
                style={{ background: on ? "color-mix(in srgb, var(--yes) 18%, transparent)" : undefined }}
              >
                <span className="text-lg leading-none">{e}</span>
                {(item.reactions[e] ?? 0) > 0 && <span className="tabular-nums text-micro text-secondary">{item.reactions[e]}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Cards ─────────────────────────────────────────────────────────────

/**
 * A post, X-style. feed: tap to open its page. detail: the post on its own
 * page — bigger, with the full time and views. reply: a reply in a thread.
 */
export function PostCard({
  item,
  actions,
  variant = "feed",
  replyingTo,
}: {
  item: PostItem;
  actions: CardActions;
  variant?: "feed" | "detail" | "reply";
  replyingTo?: string | null;
}) {
  const router = useRouter();
  const viewRef = useViewOnScreen(item.id);
  const own = actions.viewerId === item.author.id;
  const detail = variant === "detail";
  if (detail) {
    // The post on its own page, X-style: the author on top, then the post at
    // full width and a size up, the exact time, and the actions between rules.
    return (
      <article ref={viewRef} className="px-4 pt-4">
        <div className="flex items-center gap-3">
          <Face author={item.author} size={44} />
          <div className="min-w-0 flex-1 leading-tight">
            {item.author.username ? (
              <IntentLink href={`/profile/${item.author.username}`} className="block truncate text-body font-semibold text-foreground hover:underline">
                <HolderName of={item.author.id}>{item.author.name}</HolderName>
              </IntentLink>
            ) : (
              <span className="block truncate text-body font-semibold text-foreground"><HolderName of={item.author.id}>{item.author.name}</HolderName></span>
            )}
            {item.author.username && <span className="block truncate text-label text-secondary">@{item.author.username}</span>}
          </div>
          <PostMenu item={item} own={own} actions={actions} />
        </div>
        {item.body && <p className="mt-4 whitespace-pre-wrap break-words text-title-3 font-normal leading-snug text-foreground">{item.body}</p>}
        {item.attachment && (
          <div className="mt-3">
            <Photo attachment={item.attachment} first />
          </div>
        )}
        {item.room && <CallSlip room={item.room} side={item.side} authorId={item.author.id} viewerId={actions.viewerId} />}
        {item.match && !item.room && (
          <div className="mt-3">
            <MatchTag match={item.match} onMatch={actions.onMatch} />
          </div>
        )}
        <p className="mt-4 text-label text-secondary">
          <LocalTime iso={item.at} date />
          {item.views > 0 && (
            <>
              {" · "}
              <span className="font-semibold text-foreground">{compactCount(item.views)}</span> {item.views === 1 ? "view" : "views"}
            </>
          )}
        </p>
        <div className="mt-1 pb-1">
          <PostActions item={item} actions={actions} showViews={false} />
        </div>
      </article>
    );
  }
  return (
    <Row face={<Face author={item.author} />} onOpen={variant === "feed" ? () => router.push(`/arena/p/${item.id}`) : undefined} openHref={variant === "feed" ? `/arena/p/${item.id}` : undefined} rowRef={viewRef}>
      <Who
        author={item.author}
        at={item.at}
        extra={<PostMenu item={item} own={own} actions={actions} />}
      />
      {variant === "reply" && replyingTo && (
        <p className="text-label text-secondary">
          Replying to <span className="text-yes-ink">{replyingTo}</span>
        </p>
      )}
      {item.body && <p className="mt-1 whitespace-pre-wrap break-words text-body leading-relaxed text-foreground">{item.body}</p>}
      {item.attachment && (
        <div className="mt-2">
          <Photo attachment={item.attachment} />
        </div>
      )}
      {item.room && <CallSlip room={item.room} side={item.side} authorId={item.author.id} viewerId={actions.viewerId} />}
      {item.match && !item.room && (
        <div className="mt-2">
          <MatchTag match={item.match} onMatch={actions.onMatch} />
        </div>
      )}
      <PostActions item={item} actions={actions} />
    </Row>
  );
}

function ReceiptCard({ item, actions }: { item: ReceiptItem; actions: CardActions }) {
  const router = useRouter();
  const viewRef = useViewOnScreen(item.id);
  const outcome = (item.room.outcome as Side) ?? "yes";
  return (
    <Row
      face={<Face author={item.author} />}
      onOpen={() => router.push(`/arena/p/${item.id}`)}
      openHref={`/arena/p/${item.id}`}
      rowRef={viewRef}
      context={
        <Context glyph={item.won ? "check" : "miss"} color={item.won ? "var(--rival-green)" : undefined}>
          <span className={item.won ? "font-semibold text-money-ink" : "font-semibold"}>{item.won ? "Called it" : "Missed it"}</span> · called <span suppressHydrationWarning>{ago(item.calledAt)}</span> ago
        </Context>
      }
    >
      <Who author={item.author} at={item.at} />
      <p className="mt-1 whitespace-pre-wrap break-words text-body leading-relaxed text-foreground">{item.body || item.room.prediction}</p>
      {/* The result, in three calm lines: the call and how it went, the
          scoreline, then the pool and the rematch. */}
      <div className="mt-3 rounded-card px-4 py-3 edge">
        <div className="flex items-baseline justify-between gap-3">
          <p className="min-w-0 text-body font-semibold leading-snug text-foreground">{item.room.prediction}</p>
          <span className="shrink-0 text-label font-semibold" style={{ color: SIDE_COLOR[outcome] }}>
            {outcome.toUpperCase()} won
          </span>
        </div>
        {item.match && item.match.homeScore !== null && (
          <div className="mt-2 flex min-w-0 items-center gap-2 text-label text-secondary">
            <TeamCrest name={item.match.home} size={16} />
            <span className="min-w-0 truncate">{item.match.home}</span>
            <span className="shrink-0 tabular-nums font-semibold text-foreground">
              {item.match.homeScore}–{item.match.awayScore}
            </span>
            <span className="min-w-0 truncate">{item.match.away}</span>
            <TeamCrest name={item.match.away} size={16} />
          </div>
        )}
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="tabular-nums text-label text-secondary">{formatMoney(item.room.pool)} pool</span>
          {!item.won && item.rematchMatchId && (
            <IntentLink href={`/rooms/create?matchId=${item.rematchMatchId}`} className="shrink-0 rounded-full bg-yes px-4 py-1.5 text-label font-semibold text-white">
              Rematch
            </IntentLink>
          )}
        </div>
      </div>
      <PostActions item={item} actions={actions} />
    </Row>
  );
}

function ShareLink({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  async function share() {
    const url = withRef(siteUrl(`/arena/p/${id}`));
    try {
      if (navigator.share) await navigator.share({ url });
      else {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }
    } catch {}
  }
  return (
    <button type="button" onClick={share} aria-label={copied ? "Link copied" : "Share"} className="group flex h-8 items-center gap-1 rounded-full px-2 text-label transition-colors hover:text-yes-ink">
      <span className="flex h-8 w-8 items-center justify-center rounded-full transition-colors group-hover:bg-yes/10">
        <Glyph d={ICON.share} />
      </span>
      {copied && <span>Copied</span>}
    </button>
  );
}

function EntryCard({ item, actions }: { item: EntryItem; actions: CardActions }) {
  return (
    <Row face={<Face author={item.author} />}>
      <Who author={item.author} at={item.at} />
      <p className="mt-1 text-body text-secondary">
        backed <span className="font-bold uppercase" style={{ color: SIDE_COLOR[item.side] }}>{item.side}</span> with {formatMoney(item.amount)}
      </p>
      <CallSlip room={item.room} side={item.side} amount={item.amount} authorId={item.author.id} viewerId={actions.viewerId} />
      <div className="mt-3">
        <Reactions item={item} onReact={actions.onReact} />
      </div>
    </Row>
  );
}

function SettledCard({ item }: { item: SettledItem }) {
  const router = useRouter();
  const outcome = (item.room.outcome as Side) ?? "yes";
  const shown = item.winners.slice(0, 3);
  return (
    <Row face={<Gutter />} onOpen={() => router.push(`/rooms/${item.room.id}`)} context={<Context glyph="trophy">Room settled · <span suppressHydrationWarning>{ago(item.at)}</span></Context>}>
      <IntentLink href={`/rooms/${item.room.id}`} className="block text-body-lg font-semibold leading-snug text-foreground hover:underline">
        {item.room.prediction}
      </IntentLink>
      <div className="mt-2 flex min-w-0 items-center gap-2 text-label">
        <span className="shrink-0 whitespace-nowrap font-semibold" style={{ color: SIDE_COLOR[outcome] }}>
          {outcome.toUpperCase()} won
        </span>
        {shown.length > 0 && (
          <span className="flex shrink-0 -space-x-1.5">
            {shown.map((w) => (
              <span key={w.author.id} className="rounded-full ring-2 ring-background">
                <RivalCharacter name={w.author.name} imageUrl={w.author.avatar} size={20} />
              </span>
            ))}
          </span>
        )}
        <span className="min-w-0 truncate text-secondary">
          {item.winners.length === 0 ? "no winners" : `${shown.map((w) => w.author.name).join(", ")}${item.winners.length > 3 ? ` +${item.winners.length - 3}` : ""} split ${formatMoney(item.room.pool)}`}
        </span>
      </div>
    </Row>
  );
}

function HotCard({ item }: { item: HotItem }) {
  const router = useRouter();
  return (
    <Row
      face={<Gutter />}
      onOpen={() => router.push(`/rooms/${item.room.id}`)}
      context={
        <Context glyph="flame" color="var(--yes-ink)">
          <span className="font-semibold text-yes-ink">Heating up</span> · {item.recent} joined in the last 30 min
        </Context>
      }
    >
      <IntentLink href={`/rooms/${item.room.id}`} className="block text-body-lg font-semibold leading-snug text-foreground hover:underline">
        {item.room.prediction}
      </IntentLink>
      <p className="mt-1 tabular-nums text-label text-secondary">
        {formatMoney(item.room.pool)} pool · {item.room.participants} in
      </p>
    </Row>
  );
}

// The loud one. Only real match events reach here (goals, reds, VAR,
// penalties, full time, touchdowns, field goals) — so it's allowed to be big.
function MomentCard({ item, actions }: { item: MomentItem; actions: CardActions }) {
  const { title, tone, detail } = momentHeadline(item, actions.names[item.match.id]);
  const decided = decidedBy(item, actions.rooms?.[item.match.id] ?? []);
  const color = TONE[tone];
  const p = item.payload;
  const hasScore = p.home !== undefined && p.away !== undefined;
  const scorer = item.action === "game_finalised" ? null : p.side ?? null;
  const nfl = isNfl(item.match);
  const minute = !nfl && item.minute ? `${item.minute}'` : null;
  return (
    <article className="relative px-4 pb-4 pt-4" style={{ background: `linear-gradient(180deg, color-mix(in srgb, ${color} 9%, transparent), transparent 70%)` }}>
      <div className="flex items-center gap-2 tabular-nums text-micro font-bold uppercase text-secondary">
        <LeagueMark name={item.match.competition} size={12} />
        <span className="truncate">{item.match.competition}</span>
        {minute && <span>· {minute}</span>}
        <span suppressHydrationWarning className="ml-auto font-medium normal-case tracking-normal">{ago(item.at)}</span>
      </div>
      <div className="mt-3 grid grid-cols-[1fr_auto_1fr] items-center gap-3">
        <TeamSide name={item.match.home} lit={scorer === "home"} align="right" />
        <div className="flex items-baseline gap-1.5 font-display text-display font-black leading-none tabular-nums tracking-tight">
          {hasScore ? (
            <>
              <span style={{ color: scorer === "home" ? color : "var(--foreground)" }}>{p.home}</span>
              <span className="text-title-2 text-secondary">–</span>
              <span style={{ color: scorer === "away" ? color : "var(--foreground)" }}>{p.away}</span>
            </>
          ) : (
            <span className="text-title-2 text-secondary">v</span>
          )}
        </div>
        <TeamSide name={item.match.away} lit={scorer === "away"} align="left" />
      </div>
      <div className="mt-3 text-center">
        <p className="font-display text-title-3 font-extrabold uppercase" style={{ color }}>
          {title}
        </p>
        {detail && <p className="mt-0.5 text-label text-secondary">{detail}</p>}
        {decided.length > 0 && (
          <button type="button" onClick={() => actions.onRooms?.(item)} className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-caption font-semibold outline outline-1 -outline-offset-1" style={{ color, outlineColor: `color-mix(in srgb, ${color} 45%, transparent)` }}>
            {item.action === "game_finalised" ? "Settles" : "Decided"} {decided.length} {decided.length === 1 ? "room" : "rooms"}
            <span className="tabular-nums text-caption text-secondary">
              {(["yes", "no"] as const).map((o) => {
                const n = decided.filter((d) => d.outcome === o).length;
                return n ? `${o.toUpperCase()} ${n}` : null;
              }).filter(Boolean).join(" · ")}
            </span>
          </button>
        )}
      </div>
      <div className="mt-3 flex items-center gap-3">
        <Reactions item={item} onReact={actions.onReact} />
        {item.rooms > 0 && (
          <button type="button" onClick={() => (actions.onRooms ? actions.onRooms(item) : actions.onMatch(item.match.id))} className="shrink-0 whitespace-nowrap text-label text-secondary underline-offset-2 hover:text-foreground hover:underline">
            {item.rooms} {item.rooms === 1 ? "room" : "rooms"}
          </button>
        )}
        <button
          type="button"
          onClick={() => actions.onTake(item)}
          className="shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-label font-semibold text-foreground edge-strong transition-colors hover:bg-foreground/5"
        >
          {item.takes > 0 ? `Take · ${item.takes}` : "Add a take"}
        </button>
      </div>
    </article>
  );
}

function TeamSide({ name, lit }: { name: string; lit: boolean; align?: "left" | "right" }) {
  return (
    <div className="flex min-w-0 flex-col items-center gap-1.5 text-center">
      <TeamCrest name={name} size={34} />
      <span className="line-clamp-2 text-caption font-semibold leading-tight" style={{ color: lit ? "var(--foreground)" : "var(--text-secondary)" }}>
        {name}
      </span>
    </div>
  );
}
