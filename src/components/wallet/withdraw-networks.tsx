"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { RivalyMark } from "@/components/rivaly-wordmark";
import { Button, buttonClasses } from "@/components/ui";
import { COMPANY } from "@/lib/company";
import { destinationError } from "@/lib/relay/destination";
import { isFree, RELAY_NETWORKS, type RelayNetwork, type RelayWithdrawal } from "@/lib/relay/networks";
import type { WithdrawPriceResult } from "@/lib/relay/withdraw";
import { formatUsdc } from "@/lib/wallet/format";
import { MoneyDots } from "./money-dots";
import { NetworkLogo } from "./network-logo";
import { SwapText } from "./swap-text";

// The Withdraw sheet's screens while withdrawals to other networks are on.
// They only draw: what happens next is withdraw-sheet.tsx.

const dollars = (micros: number) => formatUsdc(Math.floor(micros / 10_000) / 100);
const FIELD = "w-full rounded-control border border-line bg-surface px-4 text-foreground placeholder:text-secondary transition-colors duration-150 focus:border-line-strong focus:outline-none";

function Chevron() {
  return (
    <svg aria-hidden width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className="text-secondary">
      <path d="m8 5.5 4.5 4.5L8 14.5" />
    </svg>
  );
}

export function WithdrawForm({
  network,
  wallet,
  to,
  onTo,
  amount,
  onAmount,
  balance,
  price,
  message,
  onPick,
  children,
}: {
  /** Null is Elysium: Rivaly's own network, no fee. */
  network: RelayNetwork | null;
  wallet: string;
  to: string;
  onTo: (v: string) => void;
  amount: string;
  onAmount: (v: string) => void;
  balance: number | null;
  price: WithdrawPriceResult | null;
  /** From the last try: shown instead of anything else. */
  message: { text: string; bad: boolean } | null;
  onPick: () => void;
  /** The one button. */
  children: ReactNode;
}) {
  const [left, setLeft] = useState(false);
  const name = network?.name ?? "Elysium";
  const sending = parseFloat(amount);
  const badAddress = !to ? null : network ? destinationError(network, to, wallet) : /^0x[0-9a-fA-F]{40}$/.test(to) ? null : "That isn’t an Elysium address.";
  const problem =
    message?.text ??
    (left ? badAddress : null) ??
    (balance !== null && sending > balance ? "That’s more than you have." : network && sending > 0 && sending < network.min ? `Send at least $${network.min} to ${name}.` : null) ??
    (price && !price.ok ? price.error : null);
  const arrives = !(sending > 0) ? null : network ? (price?.ok ? price.arriveMicros : null) : Math.round(sending * 1_000_000);
  const free = arrives !== null && isFree(Math.round(sending * 1_000_000), arrives);
  const asking = network && sending >= network.min && balance !== null && sending <= balance && !price;

  return (
    <div className="flex flex-col gap-3">
      <button type="button" onClick={onPick} aria-label={`Network: ${name}. Change`} className="flex h-14 w-full items-center gap-3 rounded-control bg-surface-elevated pl-4 pr-3 text-body-lg text-foreground press">
        <NetworkLogo id={network?.id ?? "elysium"} size={28} />
        {name}
        <span className="ml-auto">
          <Chevron />
        </span>
      </button>
      <input
        value={to}
        onChange={(e) => {
          setLeft(false);
          onTo(e.target.value.trim());
        }}
        onBlur={() => setLeft(true)}
        aria-label={`Address on ${name}`}
        placeholder={`Address on ${name}`}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        className={`${FIELD} h-14 text-body tabular-nums`}
      />
      <div className="relative">
        <input
          value={amount}
          onChange={(e) => onAmount(e.target.value)}
          type="number"
          inputMode="decimal"
          min="0"
          step="0.01"
          aria-label="Amount in USDC"
          placeholder="Amount"
          className={`${FIELD} h-14 pr-28 text-body-lg tabular-nums`}
        />
        <button
          type="button"
          disabled={!balance}
          onClick={() => balance && onAmount((Math.floor(balance * 100 + 1e-6) / 100).toFixed(2))}
          className="absolute inset-y-0 right-0 px-4 text-label tabular-nums text-secondary press hover:text-foreground"
        >
          {balance === null ? "…" : `Max ${formatUsdc(balance)}`}
        </button>
      </div>

      <div className="flex min-h-10 items-center justify-center text-center text-body tabular-nums">
        {problem ? (
          <p role="alert" className={message && !message.bad ? "text-secondary" : "text-no-ink"}>
            {problem}
          </p>
        ) : asking ? (
          <span role="status" aria-label="Getting the price" className="block h-3 w-28 rounded-full bg-overlay-2" />
        ) : free ? (
          <p className="font-medium text-yes-ink">{network ? "Free. Rivaly covers the fee." : "Free"}</p>
        ) : (
          <p className="text-secondary">{arrives !== null ? `About ${dollars(arrives)} arrives` : network ? `From $${network.min}` : ""}</p>
        )}
      </div>

      {children}
      <p className="text-center text-label text-secondary">The address must take USDC on {name}.</p>
    </div>
  );
}

/** The last look before it goes: how much, where to, how long, what it costs. */
export function WithdrawReview({ network, to, amount, price, message, children }: { network: RelayNetwork | null; to: string; amount: number; price: WithdrawPriceResult | null; message: string | null; children: ReactNode }) {
  const name = network?.name ?? "Elysium";
  const big = formatUsdc(amount);
  const sending = Math.round(amount * 100) * 10_000;
  const arrives = network ? (price?.ok ? price.arriveMicros : null) : sending;
  const free = arrives !== null && isFree(sending, arrives);
  const waiting = <span role="status" aria-label="Getting the price" className="block h-3 w-14 rounded-full bg-overlay-2" />;
  const rows: [string, ReactNode][] = [
    ["To", <span key="to" title={to}>{`${to.slice(0, 6)}…${to.slice(-6)}`}</span>],
    ["Time", network && price?.ok && price.seconds > 5 ? "Usually under a minute" : "About 10 seconds"],
    ...(free ? [] : ([["Arrives", arrives === null ? waiting : `~${dollars(arrives)}`]] as [string, ReactNode][])),
    ["Fee", free ? <span key="fee" className="text-yes-ink">Free</span> : arrives === null ? waiting : formatUsdc(Math.ceil((sending - arrives) / 10_000) / 100)],
  ];
  return (
    <div>
      <p className="pt-4 text-center font-display font-extrabold leading-none tracking-[-0.04em] tabular-nums text-foreground" style={{ fontSize: big.length > 7 ? 46 : 64 }}>
        {big}
      </p>
      <p className="mt-3 flex items-center justify-center gap-2 text-body-lg text-secondary">
        <NetworkLogo id={network?.id ?? "elysium"} size={22} />
        USDC on {name}
      </p>
      <dl className="mb-6 mt-9 rounded-card bg-surface-elevated px-4 py-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex h-11 items-center justify-between gap-4 text-body">
            <dt className="text-secondary">{label}</dt>
            <dd className="font-medium tabular-nums text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
      {message && (
        <p role="alert" className="mb-4 text-center text-body text-no-ink">
          {message}
        </p>
      )}
      <div className="flex flex-col">{children}</div>
      {network && <p className="mt-3 text-center text-label text-secondary">Moved by Relay</p>}
    </div>
  );
}

export function NetworkPicker({ value, onPick }: { value: RelayNetwork | null; onPick: (n: RelayNetwork | null) => void }) {
  const rows: { network: RelayNetwork | null; id: string; name: string; note: string }[] = [
    { network: null, id: "elysium", name: "Elysium", note: "Free" },
    ...RELAY_NETWORKS.map((n) => ({ network: n, id: n.id, name: n.name, note: `From $${n.min}` })),
  ];
  return (
    <ul className="-mx-2">
      {rows.map((r) => {
        const chosen = r.network === value;
        return (
          <li key={r.id}>
            <button type="button" aria-pressed={chosen} onClick={() => onPick(r.network)} className={`flex h-12 w-full items-center gap-3 rounded-control px-2 text-body-lg text-foreground press ${chosen ? "bg-surface-elevated" : ""}`}>
              <NetworkLogo id={r.id} size={28} />
              {r.name}
              <span className="ml-auto text-label tabular-nums text-secondary">{r.note}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export const PROGRESS_TITLE: Record<RelayWithdrawal["state"], string> = {
  moving: "On its way",
  late: "Taking longer",
  arrived: "It’s there",
  refunded: "Sent back",
  failed: "Needs help",
  stopped: "Not sent",
};

const CANVAS = { width: 300, height: 216 };
const MARK_Y = 108;
/** Once it's over the dots are gone, so the mark needs less room. */
const SETTLED_HEIGHT = 96;

/** The money leaving: the same dots as a deposit, moving out from the mark instead of into it. */
function LeavingDots({ state }: { state: RelayWithdrawal["state"] }) {
  const [dots, setDots] = useState<MoneyDots | null>(null);
  const made = useRef<MoneyDots | null>(null);
  const canvasRef = useCallback((el: HTMLCanvasElement | null) => {
    if (!el) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    made.current = new MoneyDots(el, { ...CANVAS, code: 0, home: MARK_Y, still });
    setDots(made.current);
    return () => made.current?.stop();
  }, []);
  useEffect(() => {
    if (!dots) return;
    if (state === "moving" || state === "late") dots.rings({ y: MARK_Y, speed: state === "late" ? -0.35 : -1 });
    else dots.leave(MARK_Y, state !== "arrived");
  }, [dots, state]);
  return (
    <div className="relative transition-[height] duration-[420ms] ease-drawer" style={{ height: state === "moving" || state === "late" ? CANVAS.height : SETTLED_HEIGHT }}>
      <canvas ref={canvasRef} aria-hidden className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-foreground" style={CANVAS} />
      <span aria-hidden className="absolute inset-0 grid place-items-center">
        <RivalyMark height={44} />
      </span>
    </div>
  );
}

export function WithdrawProgress({ withdrawal: w, onClose, onAgain }: { withdrawal: RelayWithdrawal; onClose: () => void; onAgain: () => void }) {
  const name = RELAY_NETWORKS.find((n) => n.id === w.network)?.name ?? "";
  const going = w.state === "moving" || w.state === "late";
  const line = {
    moving: `${isFree(w.amountMicros, w.arriveMicros) ? formatUsdc(w.amountMicros / 1_000_000) : `~${dollars(w.arriveMicros)}`} to ${name}, usually in seconds`,
    late: "Relay is still on it. You can close this.",
    arrived: `In your wallet on ${name}`,
    refunded: "Back in your Rivaly wallet, less network costs",
    failed: "Email us and we’ll sort it out with Relay",
    stopped: "Your money is still in your wallet",
  }[w.state];
  return (
    <div className="text-center">
      <LeavingDots state={w.state} />
      {w.state === "arrived" && <p className="mb-3 text-display font-display tabular-nums text-foreground">{isFree(w.amountMicros, w.arriveMicros) ? formatUsdc(w.amountMicros / 1_000_000) : dollars(w.arriveMicros)}</p>}
      <p role="status" className="text-body tabular-nums text-secondary">
        <SwapText>{line}</SwapText>
      </p>
      {(going || w.state === "arrived") && (
        <p className="mt-1 text-label tabular-nums text-secondary">
          To {w.to.slice(0, 6)}…{w.to.slice(-4)}
        </p>
      )}
      {w.state === "failed" && w.reference && <p className="mt-2 select-all truncate text-caption text-secondary">{w.reference}</p>}
      <div className="mt-6">
        {w.state === "failed" ? (
          <a
            href={`mailto:${COMPANY.email}?subject=${encodeURIComponent("Withdrawal help")}&body=${encodeURIComponent(`Reference: ${w.reference ?? w.id}`)}`}
            className={buttonClasses({ variant: "primary", size: "cta" })}
          >
            Email support
          </a>
        ) : (
          <Button variant={going ? "secondary" : "primary"} size="cta" onClick={w.state === "refunded" || w.state === "stopped" ? onAgain : onClose}>
            {going ? "Close" : w.state === "arrived" ? "Done" : "Try again"}
          </Button>
        )}
        {(going || w.state === "failed") && (
          <Button variant="ghost" full className="mt-2" onClick={onAgain}>
            New withdrawal
          </Button>
        )}
      </div>
    </div>
  );
}
