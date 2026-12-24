"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Drawer } from "vaul";
import { relayDepositAddress, relayNetworkPrices } from "@/app/wallet/relay-actions";
import { RivalyMark } from "@/components/rivaly-wordmark";
import { Button, buttonClasses, IconButton } from "@/components/ui";
import { COMPANY } from "@/lib/company";
import { EXAMPLE_DOLLARS, RELAY_MIN_DOLLARS, RELAY_NETWORKS, ROUTE_NETWORK, TRON_MIN_DOLLARS, type RelayDeposit, type RelayPrices, type RelayQuote, type RelayRoute } from "@/lib/relay/networks";
import { formatUsdc } from "@/lib/wallet/format";
import { MoneyDots } from "./money-dots";
import { SwapText } from "./swap-text";

// Deposit, with other networks on: one address, one button. The Rivaly mark in
// the middle of the code stays put from start to finish; the code's dots become
// the money going into it. Everything else is behind "Networks and fees".

type Pane = RelayRoute | "elysium";
/** `share`: how wide its tab is, so the long name has room beside the short ones. */
const PANES: { id: Pane; label: string; share: number }[] = [
  { id: "evm", label: "Most networks", share: 36 },
  { id: "solana", label: "Solana", share: 22 },
  { id: "tron", label: "Tron", share: 18 },
  { id: "elysium", label: "Elysium", share: 24 },
];

type Stage = "send" | "returns" | "fees" | RelayDeposit["state"];
/** The sheet's height on each screen, where the mark rests, and where the text under it starts. */
const LAYOUT: Record<Stage, { height: number; mark: number; text: number }> = {
  send: { height: 598, mark: 276, text: 428 },
  returns: { height: 404, mark: 172, text: 216 },
  fees: { height: 640, mark: 276, text: 428 },
  moving: { height: 438, mark: 180, text: 312 },
  late: { height: 438, mark: 180, text: 312 },
  arrived: { height: 362, mark: 124, text: 180 },
  refunded: { height: 326, mark: 124, text: 200 },
  failed: { height: 354, mark: 124, text: 200 },
};
const CANVAS = { width: 300, height: 360, top: 60 };
const CODE_SIZE = 214.5;

const cents = (micros: number) => formatUsdc(Math.floor(micros / 10_000) / 100);
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
const takes = (seconds: number) => (seconds <= 60 ? "in a minute" : `in about ${Math.ceil(seconds / 60)} minutes`);
const prefersStill = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const TITLE: Record<Exclude<Stage, "send">, string> = {
  returns: "Your Tron address",
  fees: "Networks and fees",
  moving: "On its way",
  late: "Taking longer",
  arrived: "It’s in",
  refunded: "Sent back",
  failed: "Needs help",
};
const LINE: Record<RelayDeposit["state"], string> = {
  moving: "Usually under a minute",
  late: "Relay is still on it. You can close this.",
  arrived: "In your Rivaly wallet",
  refunded: "Back where it came from, less network costs",
  failed: "Email us and we’ll sort it out with Relay",
};

/** Counts up once, when the money lands. */
function LandedAmount({ micros }: { micros: number }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const start = performance.now() + 120;
    const length = prefersStill() ? 0 : 800;
    let frame = requestAnimationFrame(function step(now) {
      const p = length ? Math.min(1, Math.max(0, (now - start) / length)) : 1;
      setShown(micros * (1 - (1 - p) ** 4));
      if (p < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [micros]);
  return (
    <p className="text-display font-display tabular-nums text-money-ink">
      <span className="sr-only">{cents(micros)} added</span>
      <span aria-hidden>+{cents(shown)}</span>
    </p>
  );
}

export function RelayDepositSheet({
  open,
  onClose,
  elysiumAddress,
  offered,
  deposit,
  onDismiss,
}: {
  open: boolean;
  onClose: () => void;
  elysiumAddress: string;
  /** False when only a deposit already on its way is left to show. */
  offered: boolean;
  deposit: RelayDeposit | null;
  onDismiss: () => void;
}) {
  const [pane, setPane] = useState<Pane>("evm");
  const [fees, setFees] = useState(false);
  const [quotes, setQuotes] = useState<Partial<Record<RelayRoute, RelayQuote>>>({});
  const [errors, setErrors] = useState<Partial<Record<RelayRoute, string>>>({});
  /** Tron only: it has to know where a payment that fails goes back. */
  const [askingReturns, setAskingReturns] = useState(false);
  const [prices, setPrices] = useState<RelayPrices | null>(null);
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  const [warned, setWarned] = useState(false);
  const copyTimer = useRef(0);

  const stage: Stage = deposit ? deposit.state : fees ? "fees" : pane === "tron" && askingReturns ? "returns" : "send";
  const layout = LAYOUT[stage];
  const own = pane === "elysium";
  const quote = own ? null : quotes[pane];
  const error = own ? null : errors[pane];
  const address = own ? elysiumAddress : quote?.address;

  const ask = useCallback(async (route: RelayRoute, refundTo?: string) => {
    const res = await relayDepositAddress(route, refundTo).catch(() => null);
    if (res?.ok) {
      setQuotes((q) => ({ ...q, [route]: res.quote }));
      setErrors((e) => ({ ...e, [route]: undefined }));
      setAskingReturns(false);
    } else if (res?.askRefund && !res.error) setAskingReturns(true);
    else setErrors((e) => ({ ...e, [route]: res?.error ?? "Check your connection and try again." }));
  }, []);

  const needs = open && offered && !deposit && !own && !quote && !error && stage !== "returns" ? pane : null;
  useEffect(() => {
    if (!needs) return;
    const id = window.setTimeout(() => void ask(needs), 0);
    return () => window.clearTimeout(id);
  }, [needs, ask]);

  // Once it has slid shut: fresh next time, and a finished deposit is put away.
  useEffect(() => {
    if (open) return;
    const id = window.setTimeout(() => {
      if (deposit && deposit.state !== "moving" && deposit.state !== "late") onDismiss();
      setPane("evm");
      setFees(false);
      setAskingReturns(false);
      setQuotes({});
      setErrors({});
      setPrices(null);
      setCopied("no");
      setWarned(false);
    }, 500);
    return () => window.clearTimeout(id);
  }, [open, deposit, onDismiss]);

  // ── The dots ──
  const [dots, setDots] = useState<MoneyDots | null>(null);
  const canvasRef = useCallback((el: HTMLCanvasElement | null) => {
    if (!el) return;
    const made = new MoneyDots(el, { width: CANVAS.width, height: CANVAS.height, code: CODE_SIZE, home: LAYOUT.send.mark - CANVAS.top, still: prefersStill() });
    setDots(made);
    return () => {
      made.stop();
      setDots(null);
    };
  }, []);
  const y = layout.mark - CANVAS.top;
  useEffect(() => {
    if (!dots || stage === "fees") return;
    if (stage === "send") {
      if (address) dots.code(address);
      else dots.rings({ onCard: true, speed: error ? 0.2 : 1.6 });
    } else if (stage === "moving" || stage === "late") dots.rings({ y, speed: stage === "late" ? 0.35 : 1 });
    else dots.leave(y, stage === "arrived" || stage === "returns");
  }, [dots, stage, address, error, y]);

  function choose(next: Pane) {
    if (next === pane) return;
    setPane(next);
    setCopied("no");
    setWarned(false);
    // Coming back to one that failed asks again.
    if (next !== "elysium") setErrors((e) => ({ ...e, [next]: undefined }));
  }

  async function copy() {
    if (!address) return;
    window.clearTimeout(copyTimer.current);
    try {
      await navigator.clipboard.writeText(address);
      setCopied("yes");
      copyTimer.current = window.setTimeout(() => setCopied("no"), 2000);
    } catch {
      // Not allowed to copy: show the whole address to select by hand.
      setCopied("failed");
    }
    setWarned(true);
  }

  function showFees() {
    setFees(true);
    if (!prices) void relayNetworkPrices().then((p) => Object.keys(p).length > 0 && setPrices(p), () => undefined);
  }

  const back = stage === "fees" ? () => setFees(false) : stage === "returns" && quote ? () => setAskingReturns(false) : offered && deposit && deposit.state !== "arrived" ? onDismiss : null;
  const title = stage === "send" ? (own ? "Send USDC" : pane === "tron" ? "Send USDT" : "Send USDC or USDT") : TITLE[stage];
  const line = own
    ? "Only USDC, only on Elysium. No fee."
    : (error ??
      (!quote
        ? "Getting your address"
        : quote.route === "tron"
          ? `$${TRON_MIN_DOLLARS} or more. Fee about ${cents(EXAMPLE_DOLLARS * 1_000_000 - quote.arriveMicros)}, takes a minute`
          : `Send $${EXAMPLE_DOLLARS} on ${ROUTE_NETWORK[quote.route].name}, get ~${cents(quote.arriveMicros)} ${takes(quote.seconds)}`));

  return (
    <Drawer.Root
      open={open}
      onOpenChange={(next) => !next && onClose()}
      repositionInputs={false}
    >
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-40 bg-scrim" />
        <Drawer.Content aria-describedby={undefined} className="fixed inset-x-0 bottom-0 z-50 mx-auto max-w-md rounded-t-sheet bg-surface shadow-sheet outline-none">
          <div aria-hidden className="absolute left-1/2 top-2 z-10 h-1 w-9 -translate-x-1/2 rounded-full bg-line-strong" />
          <div className="max-h-[92dvh] overflow-y-auto overflow-x-hidden overscroll-contain pb-[env(safe-area-inset-bottom)]">
            <div className="relative overflow-hidden transition-[height] duration-[420ms] ease-drawer" style={{ height: layout.height }}>
              <div className="absolute inset-x-3 top-5 z-10 flex h-11 items-center justify-between">
                <span className="w-10">
                  {back && (
                    <IconButton label="Back" onClick={back}>
                      <svg aria-hidden width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 4.5 6.5 10l5.5 5.5" />
                      </svg>
                    </IconButton>
                  )}
                </span>
                <Drawer.Title aria-live="polite" className="text-title-2 font-display text-foreground">
                  <SwapText>{title}</SwapText>
                </Drawer.Title>
                <IconButton label="Close" onClick={onClose}>
                  <svg aria-hidden width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
                    <path d="m4 4 10 10M14 4 4 14" />
                  </svg>
                </IconButton>
              </div>

              {stage === "fees" ? (
                <Fees
                  prices={prices}
                  returnsTo={pane === "tron" ? (quote?.refundTo ?? null) : null}
                  onChangeReturns={() => {
                    setFees(false);
                    setAskingReturns(true);
                  }}
                />
              ) : (
                <>
                  {(stage === "send" || stage === "returns") && <NetworkTabs value={pane} onChange={choose} />}

                  <div
                    role="img"
                    aria-label={address ? `QR code for ${address}` : "Getting your address"}
                    aria-hidden={stage !== "send"}
                    className={`absolute left-1/2 size-64 -translate-x-1/2 rounded-sheet bg-white transition-[opacity,scale] duration-300 ease-drawer ${stage === "send" ? "" : "scale-90 opacity-0"}`}
                    style={{ top: LAYOUT.send.mark - 128 }}
                  />
                  <canvas ref={canvasRef} aria-hidden className="pointer-events-none absolute left-1/2 -translate-x-1/2 text-foreground" style={CANVAS} />
                  <div
                    aria-hidden
                    className={`pointer-events-none absolute left-1/2 top-0 transition-transform duration-[420ms] ease-drawer [&_svg]:transition-colors [&_svg]:duration-200 ${stage === "send" ? "[&_svg]:text-black" : ""}`}
                    style={{ transform: `translate(-50%, ${layout.mark - 22}px) scale(${stage === "send" ? 0.78 : 1})` }}
                  >
                    <RivalyMark height={44} />
                  </div>

                  <div className="absolute inset-x-6 top-0 text-center transition-transform duration-[420ms] ease-drawer" style={{ transform: `translateY(${layout.text}px)` }}>
                    {deposit ? (
                      <Progress deposit={deposit} onClose={onClose} onAgain={offered ? onDismiss : null} />
                    ) : stage === "returns" ? (
                      <ReturnsForm start={quote?.refundTo ?? ""} error={error ?? null} onSave={(to) => ask("tron", to)} />
                    ) : (
                      <>
                        {copied === "failed" && address ? (
                          <p className="flex h-6 select-all items-center justify-center text-micro tabular-nums text-foreground">{address}</p>
                        ) : (
                          <p role={error ? "alert" : undefined} className="flex h-6 items-center justify-center whitespace-nowrap text-body tabular-nums text-secondary max-[359px]:text-caption">
                            <SwapText>{line}</SwapText>
                          </p>
                        )}
                        <Button
                          variant={error ? "secondary" : "primary"}
                          size="cta"
                          className="mt-6 tabular-nums"
                          disabled={!address && !error}
                          onClick={() => {
                            if (error && !own) setErrors((e) => ({ ...e, [pane]: undefined }));
                            else void copy();
                          }}
                        >
                          <SwapText>{error ? "Try again" : copied === "yes" ? "Copied" : address ? `Copy ${short(address)}` : "Copy address"}</SwapText>
                        </Button>
                        {own ? (
                          <p className="mt-2 flex h-11 items-center justify-center text-label text-secondary">Your own wallet address</p>
                        ) : (
                          <button type="button" onClick={showFees} className="mt-2 h-11 w-full text-label text-secondary press">
                            {warned ? (
                              <SwapText>Not from KuCoin, MEXC, HTX or Kraken</SwapText>
                            ) : (
                              <span className="flex items-center justify-center gap-2">
                                <span className="flex gap-1">
                                  {RELAY_NETWORKS.filter((n) => n.route === pane).map((n) => (
                                    <NetworkLogo key={n.id} id={n.id} name={n.name} size={20} />
                                  ))}
                                </span>
                                Moved by Relay
                                <span className="text-foreground">Fees ›</span>
                              </span>
                            )}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

function NetworkTabs({ value, onChange }: { value: Pane; onChange: (p: Pane) => void }) {
  const at = PANES.findIndex((p) => p.id === value);
  const before = PANES.slice(0, at).reduce((sum, p) => sum + p.share, 0);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div
      role="radiogroup"
      aria-label="Network"
      className="absolute inset-x-6 top-20 flex h-11 rounded-card bg-surface-elevated p-1"
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const next = (at + step + PANES.length) % PANES.length;
        onChange(PANES[next].id);
        refs.current[next]?.focus();
      }}
    >
      <span aria-hidden className="absolute bottom-1 left-1 top-1 rounded-control bg-overlay-2 transition-[width,transform] duration-[260ms] ease-drawer" style={{ width: `calc((100% - 8px) * ${PANES[at].share / 100})`, transform: `translateX(${(before / PANES[at].share) * 100}%)` }} />
      {PANES.map((p, i) => (
        <button
          key={p.id}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={p.id === value}
          tabIndex={p.id === value ? 0 : -1}
          style={{ width: `${p.share}%` }}
          onClick={() => onChange(p.id)}
          className={`relative rounded-control text-label transition-colors duration-150 ${p.id === value ? "text-foreground" : "text-secondary hover:text-foreground"}`}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}

/** Named when it stands alone; silent beside the network's name. */
function NetworkLogo({ id, name = "", size }: { id: string; name?: string; size: number }) {
  // eslint-disable-next-line @next/next/no-img-element -- tiny static SVGs, nothing to optimise
  return <img src={`/networks/${id}.svg`} alt={name} width={size} height={size} className="rounded-full" />;
}

/** Asked once. Relay can't tell who sent a Tron payment, so it has to be told where a failed one goes. */
function ReturnsForm({ start, error, onSave }: { start: string; error: string | null; onSave: (to: string) => Promise<void> }) {
  const [to, setTo] = useState(start);
  const [saving, setSaving] = useState(false);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setSaving(true);
        await onSave(to);
        setSaving(false);
      }}
    >
      <label htmlFor="returns-to" role={error ? "alert" : undefined} className="block h-6 whitespace-nowrap text-body text-secondary max-[359px]:text-caption">
        {error ?? "If a payment fails, it goes back here"}
      </label>
      <input
        id="returns-to"
        value={to}
        onChange={(e) => setTo(e.target.value.trim())}
        placeholder="T…"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        maxLength={64}
        aria-invalid={error ? true : undefined}
        className="mt-4 h-14 w-full rounded-control border border-line-strong bg-surface-elevated px-4 text-center text-body tabular-nums text-foreground transition-colors placeholder:text-secondary focus:border-foreground focus:outline-none"
      />
      <Button type="submit" variant="primary" size="cta" className="mt-3" pending={saving} disabled={!to}>
        Continue
      </Button>
    </form>
  );
}

function Fees({ prices, returnsTo, onChangeReturns }: { prices: RelayPrices | null; returnsTo: string | null; onChangeReturns: () => void }) {
  const rows = [
    ...RELAY_NETWORKS.map((n) => ({ id: n.id, name: n.name, micros: prices?.[n.id] })),
    { id: "elysium" as const, name: "Elysium", micros: EXAMPLE_DOLLARS * 1_000_000 },
  ];
  return (
    <div className="absolute inset-x-6 top-20">
      <p className="flex justify-between text-label text-secondary">
        <span>Send ${EXAMPLE_DOLLARS} from</span>
        <span>Get about</span>
      </p>
      <ul className="mt-3">
        {rows.map((r) => (
          <li key={r.id} className="flex h-11 items-center gap-3 text-body-lg text-foreground">
            <NetworkLogo id={r.id} size={28} />
            {r.name}
            <span className="ml-auto tabular-nums text-secondary">{r.micros ? cents(r.micros) : prices ? "–" : <span aria-label="Loading" className="block h-3 w-12 rounded-full bg-overlay-2" />}</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-label text-secondary">
        Send at least ${RELAY_MIN_DOLLARS}, or ${TRON_MIN_DOLLARS} on Tron. Other coins can be lost. Don’t send from KuCoin, MEXC, HTX or Kraken. Relay, a separate company, moves the money.{" "}
        <Link href="/terms#wallet" className="underline underline-offset-2 hover:text-foreground">
          Terms
        </Link>
      </p>
      {returnsTo && (
        <p className="mt-2 text-label text-secondary">
          Failed Tron payments go back to {short(returnsTo)}.{" "}
          <button type="button" onClick={onChangeReturns} className="text-foreground underline underline-offset-2">
            Change
          </button>
        </p>
      )}
    </div>
  );
}

function Progress({ deposit, onClose, onAgain }: { deposit: RelayDeposit; onClose: () => void; onAgain: (() => void) | null }) {
  const { state, route, arrivedMicros, id } = deposit;
  return (
    <>
      {state === "arrived" && arrivedMicros !== null && <LandedAmount micros={arrivedMicros} />}
      <p role="status" className={`flex h-6 items-center justify-center whitespace-nowrap text-body text-secondary ${state === "arrived" ? "mt-3" : ""}`}>
        <SwapText>{state === "refunded" && route === "tron" ? "Back to your Tron address, less network costs" : LINE[state]}</SwapText>
      </p>
      {state === "failed" && <p className="mt-2 select-all truncate text-caption text-secondary">{id}</p>}
      <div className="mt-6">
        {state === "failed" ? (
          <a
            href={`mailto:${COMPANY.email}?subject=${encodeURIComponent("Deposit help")}&body=${encodeURIComponent(`Reference: ${id}`)}`}
            className={buttonClasses({ variant: "primary", size: "cta" })}
          >
            Email support
          </a>
        ) : state === "refunded" && onAgain ? (
          <Button variant="primary" size="cta" onClick={onAgain}>
            Try again
          </Button>
        ) : (
          <Button variant={state === "arrived" ? "primary" : "secondary"} size="cta" onClick={onClose}>
            {state === "arrived" ? "Done" : "Close"}
          </Button>
        )}
      </div>
    </>
  );
}
