"use client";
import { MIN_STAKE_FLOOR_CENTS } from "@/lib/markets";
import { track } from "@/lib/analytics/track";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { EntrySide } from "@/lib/types";
import { formatMoney } from "@/lib/mock-data";
import { useCurrentUser } from "./current-user-provider";
import { openAuthModal } from "@/lib/auth-modal-store";
import { GiftMark } from "./gifts/gift-button";
import { centsWithGift } from "@/lib/gifts/balance";
import { giftLeaving, refreshGift, useGift } from "@/lib/gifts/store";
import { useStakeable } from "@/lib/wallet/use-stakeable";
import { StakeInput, stakeError } from "./create-room/bet-step";
import { WalletLine } from "./wallet/wallet-line";
import { StakeButton } from "./stake-button";
import { useStake } from "@/lib/escrow/use-stake";
import { explorerTxUrl, txNetwork } from "@/lib/wallet/constants";
import { CallItPrompt } from "./arena/call-it-prompt";
import { estimateWin, pct } from "@/lib/fees";
import { centsToStake, stakeToCents } from "@/lib/stake-amount";
import { haptic } from "@/lib/haptics";
import { SidePill } from "./ui/controls";
import { Button } from "./ui/button";

const SIDE = {
  yes: { label: "YES", color: "var(--yes)", ink: "text-yes-ink", ring: "outline-yes" },
  no: { label: "NO", color: "var(--no)", ink: "text-no-ink", ring: "outline-no" },
} as const;

const SUGGESTED_STAKE_CENTS = 10_00;

// Take a side, pick a stake inside the room's limits, join — backed by the
// devnet USDC in your own embedded wallet. A "no limit" room means the
// joiner chooses the amount; it never silently enters everyone at the
// minimum. Signed-out visitors are sent to sign in and come straight back
// here with their side still picked.
// How long a choice has to sit still before it's prepared (typing "25" is one prepare, not two).
const WARM_SETTLE_MS = 600;

export function JoinPanel({
  roomId,
  minStakeCents,
  maxStakeCents,
  initialEntry = null,
  initialSide = null,
  returnPath,
  canCall = false,
  pool = null,
  warmOnOpen = false,
  founders = false,
}: {
  roomId: string;
  minStakeCents: number;
  maxStakeCents: number | null;
  /** The room's money right now and its fee rates, for the "if you win" line. */
  pool?: { yesCents: number; noCents: number; feeBps: number; hostFeeBps: number } | null;
  initialEntry?: EntrySide | null;
  initialSide?: EntrySide | null;
  returnPath: string;
  /** Public room: right after staking, offer to post it to the Arena as a call. */
  canCall?: boolean;
  /** Shown because the person opened it (the phone's stake sheet): get the stake ready straight away. */
  warmOnOpen?: boolean;
  /** A founders room: a free stake can be used here. */
  founders?: boolean;
}) {
  const router = useRouter();
  const currentUser = useCurrentUser();
  const { gift, before } = useGift();
  const wallet = useStakeable();
  const [side, setSide] = useState<EntrySide>(initialSide ?? "yes");
  // A free stake goes against someone: it works on a side once there's money on the other.
  const across = pool ? (side === "yes" ? pool.noCents : pool.yesCents) : 1;
  const giftCents = founders && gift && across > 0 ? gift.cents : 0;
  const giftWaits = founders && gift !== null && across === 0;
  // What they can stake here: their own money, plus the free stake if it works in this room (one already in the wallet is only left out where it doesn't).
  const stakeable = { ...wallet, availableCents: wallet.availableCents === null ? null : gift?.inWallet ? wallet.availableCents + giftCents - gift.cents : centsWithGift(wallet.availableCents, giftCents > 0 ? gift : null, before) };
  // Never below the $1 floor, even on rooms made before it existed.
  const limits = { minCents: Math.max(MIN_STAKE_FLOOR_CENTS, minStakeCents), maxCents: maxStakeCents, error: null };
  const suggested = Math.max(minStakeCents, SUGGESTED_STAKE_CENTS);
  const [stakeDollars, setStakeDollars] = useState(
    centsToStake(maxStakeCents === null ? suggested : Math.min(suggested, maxStakeCents)),
  );
  const [entered, setEntered] = useState<{ side: EntrySide; cents: number | null; signature: string | null } | null>(
    initialEntry ? { side: initialEntry, cents: null, signature: null } : null,
  );
  const [error, setError] = useState<string | null>(null);
  const { stake, warm, phase, slow, blocker, reconnect } = useStake();
  const pending = phase !== "idle";

  // Tapped while the wallet is still arriving (the sign-in kit loads in the
  // background): hold the tap and carry it out the moment the wallet is ready,
  // so nobody has to tap twice. Deferred a tick — submit() sets state.
  const [queued, setQueued] = useState(false);
  const submitRef = useRef<() => void>(() => {});
  useEffect(() => {
    submitRef.current = submit;
  });
  useEffect(() => {
    if (!queued || blocker?.busy) return;
    const t = window.setTimeout(() => {
      setQueued(false);
      submitRef.current();
    }, 0);
    return () => window.clearTimeout(t);
  }, [queued, blocker]);

  // The free stake is all they have: start on that amount, once, not on one they can't cover.
  const [fitted, setFitted] = useState(false);
  if (!fitted && giftCents > 0 && stakeable.availableCents !== null) {
    setFitted(true);
    if (stakeable.availableCents < stakeToCents(stakeDollars) && giftCents >= limits.minCents) setStakeDollars(centsToStake(giftCents));
  }

  const stakeCents = stakeToCents(stakeDollars);
  const problem = stakeError(stakeCents, limits);
  const short = stakeable.hasLoaded && stakeable.availableCents !== null && stakeable.availableCents < stakeCents;

  // Get the stake ready before the slide: once the panel is in use (the sheet
  // was opened, or the side or amount was changed here), prepare the current
  // choice after it has settled for a moment. Preparing reads and reserves
  // the terms for 2 minutes; nothing is signed or sent until the slide, and
  // the slide only uses it for this exact choice.
  // (State adjusted during render, React's pattern for deriving from a change.)
  const [inUse, setInUse] = useState(warmOnOpen);
  const [firstChoice] = useState(`${side}:${stakeDollars}`);
  if (!inUse && `${side}:${stakeDollars}` !== firstChoice) setInUse(true);
  const canWarm = inUse && Boolean(currentUser) && !blocker && !problem && !short && !pending && !entered;
  useEffect(() => {
    if (!canWarm) return;
    const t = window.setTimeout(() => warm({ kind: "join", roomId, side, amountCents: stakeCents }), WARM_SETTLE_MS);
    return () => window.clearTimeout(t);
  }, [canWarm, warm, roomId, side, stakeCents]);

  if (entered) {
    return (
      <div className={`enter-pop rounded-card bg-surface p-4 outline outline-1 -outline-offset-1 ${SIDE[entered.side].ring}`}>
        <p className="text-body font-semibold text-foreground">
          You&rsquo;re in — backing <span className={SIDE[entered.side].ink}>{SIDE[entered.side].label}</span>
          {entered.cents !== null && <> with {formatMoney(entered.cents)}</>}
        </p>
        <p className="mt-1 text-caption text-secondary">
          Locked in escrow. Win and you split the pool with everyone on your side.
        </p>
        {entered.signature && (
          <a
            href={explorerTxUrl(entered.signature)}
            target="_blank"
            rel="noopener noreferrer"
            className="hover-link mt-2 inline-block text-caption text-secondary underline underline-offset-2"
          >
            Verify your stake on {txNetwork(entered.signature)} ↗
          </a>
        )}
        {canCall && entered.cents !== null && <CallItPrompt roomId={roomId} side={entered.side} />}
      </div>
    );
  }

  const accent = SIDE[side].color;

  const comeBackTo = `${returnPath}${returnPath.includes("?") ? "&" : "?"}side=${side}`;

  // The slide has started on a stake that's ready to go: prepare it now.
  function warmUp() {
    if (!currentUser || blocker || problem || short || pending) return;
    warm({ kind: "join", roomId, side, amountCents: stakeCents });
  }

  function submit() {
    if (!currentUser) {
      openAuthModal({ next: comeBackTo });
      return;
    }
    if (blocker?.busy) {
      setQueued(true);
      return;
    }
    if (blocker) {
      void reconnect(comeBackTo);
      return;
    }
    if (problem || short || pending) return;
    setError(null);
    if (giftCents > 0 && wallet.availableCents !== null) giftLeaving(wallet.availableCents);
    void (async () => {
      // Gasless on-chain stake into escrow; the entry exists only once the
      // transfer is verified.
      const res = await stake({ kind: "join", roomId, side, amountCents: stakeCents });
      track(res.ok ? "stake_submitted" : "stake_failed", res.ok ? { amount: stakeCents, side } : { kind: "join", code: res.code ?? "error" });
      if (res.ok) {
        haptic("tick");
        window.setTimeout(() => {
          setEntered({ side, cents: stakeCents, signature: res.signature });
          stakeable.refresh();
          if (giftCents > 0) void refreshGift();
          router.refresh();
        }, 450);
      } else {
        setError(res.error);
        if (giftCents > 0) void refreshGift();
        if (res.code === "insufficient_balance") stakeable.refresh();
      }
    })();
  }

  return (
    <div className="flex flex-col gap-4 rounded-card bg-surface p-4 edge">
      <div>
        <p className="text-label font-semibold text-secondary">Take a side</p>
        <div className="mt-3 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Side">
          {(["yes", "no"] as const).map((s) => (
            <SidePill key={s} side={s} selected={side === s} onClick={() => setSide(s)} />
          ))}
        </div>
      </div>

      <StakeInput valueDollars={stakeDollars} onChange={setStakeDollars} limits={limits} error={problem} side={side} />
      {pool && !problem && <WinLine side={side} stakeCents={stakeCents} pool={pool} />}
      <WalletLine
        needCents={stakeCents}
        signedIn={Boolean(currentUser)}
        availableCents={stakeable.availableCents}
        hasLoaded={stakeable.hasLoaded}
        giftCents={giftCents}
      />
      {giftWaits && !entered && (
        <p className="flex items-center gap-2 text-caption text-secondary">
          <GiftMark size={18} />
          Your free stake works on {SIDE[side === "yes" ? "no" : "yes"].label} right now. It needs someone to play against.
        </p>
      )}

      {error && (
        <p role="alert" className="text-caption text-no-ink">
          {error}
        </p>
      )}
      {currentUser ? (
        <>
          <StakeButton
            phase={phase}
            slow={slow}
            onClick={submit}
            onStart={warmUp}
            disabled={queued || (!blocker && (Boolean(problem) || short))}
            color={accent}
            slide={!blocker && !problem && !short}
          >
            {blocker?.label ? blocker.label : problem ? "Join" : `Join with ${formatMoney(stakeCents)} on ${SIDE[side].label}`}
          </StakeButton>
          {blocker?.hint && <p className="-mt-2 text-center text-caption text-secondary">{blocker.hint}</p>}
        </>
      ) : (
        <Button variant={side} size="cta" onClick={submit}>
          Sign in to join
        </Button>
      )}
    </div>
  );
}

// What this stake pays if its side wins, from the room as it stands — with
// the fee spelled out, never folded in quietly. It moves as others join.
function WinLine({
  side,
  stakeCents,
  pool,
}: {
  side: EntrySide;
  stakeCents: number;
  pool: { yesCents: number; noCents: number; feeBps: number; hostFeeBps: number };
}) {
  const win = estimateWin({ stakeCents, side, ...pool });
  const totalBps = pool.feeBps + pool.hostFeeBps;
  if (!win) {
    return <p className="-mt-1 text-caption text-secondary">Nobody&rsquo;s on the other side yet — if nobody joins it, you get your stake back.</p>;
  }
  return (
    <p className="-mt-1 text-caption text-secondary">
      If {SIDE[side].label} wins right now: <span className="font-semibold tabular-nums text-foreground">{formatMoney(win.payoutCents)}</span>
      {totalBps > 0 && win.feeCents > 0 && <> · after a {pct(totalBps)} fee on winnings ({formatMoney(win.feeCents)})</>}
    </p>
  );
}
