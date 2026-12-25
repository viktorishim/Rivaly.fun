"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Drawer } from "vaul";
import { relayDepositAddress, relayDepositStart, relayNetworkPrices } from "@/app/wallet/relay-actions";
import { RivalyMark } from "@/components/rivaly-wordmark";
import { Button, buttonClasses, IconButton } from "@/components/ui";
import { COMPANY } from "@/lib/company";
import type { RelayQuoteResult } from "@/lib/relay/flow";
import { EXAMPLE_DOLLARS, FREE_UP_TO, isFree, RELAY_NETWORKS, ROUTE_NETWORK, type RelayDeposit, type RelayPrices, type RelayQuote, type RelayRoute } from "@/lib/relay/networks";
import { formatUsdc } from "@/lib/wallet/format";
import { MoneyDots } from "./money-dots";
import { NetworkLogo } from "./network-logo";
import { SwapText } from "./swap-text";

// Deposit, with other networks on: one address, one button. The Rivaly mark in
// the middle of the code stays put from start to finish; the code's dots become
// the money going into it. Everything else is behind "Networks".

type Pane = RelayRoute | "elysium";
const PANES: { id: Pane; label: string }[] = [
  { id: "evm", label: "Base + 10 more" },
  { id: "solana", label: "Solana" },
  { id: "elysium", label: "Elysium" },
];

type Stage = "send" | "fees" | RelayDeposit["state"];
/** The sheet's height on each screen, where the mark rests, and where the text under it starts. */
const LAYOUT: Record<Stage, { height: number; mark: number; text: number }> = {
  send: { height: 624, mark: 276, text: 426 },
  fees: { height: 712, mark: 276, text: 426 },
  moving: { height: 438, mark: 180, text: 312 },
  late: { height: 438, mark: 180, text: 312 },
  arrived: { height: 362, mark: 124, text: 180 },
  refunded: { height: 326, mark: 124, text: 200 },
  failed: { height: 354, mark: 124, text: 200 },
};
const CANVAS = { width: 300, height: 360, top: 60 };
const CODE_SIZE = 214.5;
/** Logos beside "See all". The first few take both coins; the list behind it says what each one takes. */
const SHOWN = 4;

const cents = (micros: number) => formatUsdc(Math.floor(micros / 10_000) / 100);
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
const EXAMPLE_MICROS = EXAMPLE_DOLLARS * 1_000_000;
const takes = (seconds: number) => (seconds <= 60 ? "Usually here in seconds" : `Usually here in ${Math.ceil(seconds / 60)} minutes`);
const prefersStill = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const TITLE: Record<Exclude<Stage, "send">, string> = {
  fees: "Networks",
  moving: "On its way",
  late: "Taking longer",
  arrived: "It’s in",
  refunded: "Sent back",
  failed: "Needs help",
};
const LINE: Record<RelayDeposit["state"], string> = {
  moving: "Usually here in seconds",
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
  const [prices, setPrices] = useState<RelayPrices | null>(null);
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  const [warned, setWarned] = useState(false);
  const copyTimer = useRef(0);

  const stage: Stage = deposit ? deposit.state : fees ? "fees" : "send";
  const layout = LAYOUT[stage];
  const own = pane === "elysium";
  const quote = own ? null : quotes[pane];
  const error = own || quote ? null : errors[pane];
  const here = RELAY_NETWORKS.filter((n) => n.route === pane);
  const address = own ? elysiumAddress : quote?.address;

  const answered = useCallback((route: RelayRoute, res: RelayQuoteResult | null) => {
    setQuotes((q) => ({ ...q, [route]: res ? (res.ok ? res.quote : undefined) : q[route] }));
    setErrors((e) => ({ ...e, [route]: res?.ok ? undefined : (res?.error ?? "Check your connection and try again.") }));
  }, []);
  const ask = useCallback(
    async (route: RelayRoute) => {
      setErrors((e) => ({ ...e, [route]: undefined }));
      answered(route, await relayDepositAddress(route).catch(() => null));
    },
    [answered],
  );

  // Both addresses together, so changing tabs never waits. Opened again, the
  // last ones show at once while they're checked.
  const asking = open && offered && !deposit;
  useEffect(() => {
    if (!asking) return;
    let on = true;
    const id = window.setTimeout(async () => {
      const both = await relayDepositStart().catch(() => null);
      for (const route of ["evm", "solana"] as const) {
        // A promise from the server can't be chained as it is, so it's wrapped.
        void Promise.resolve(both ? both[route] : null)
          .catch(() => null)
          .then((res) => on && answered(route, res));
      }
    }, 0);
    return () => {
      on = false;
      window.clearTimeout(id);
    };
  }, [asking, answered]);

  const loadPrices = useCallback(async () => {
    const p = await relayNetworkPrices().catch(() => null);
    if (p && Object.keys(p).length > 0) setPrices(p);
  }, []);
  useEffect(() => {
    if (!asking) return;
    const id = window.setTimeout(() => void loadPrices(), 0);
    return () => window.clearTimeout(id);
  }, [asking, loadPrices]);

  // Once it has slid shut: fresh next time, and a finished deposit is put away.
  useEffect(() => {
    if (open) return;
    const id = window.setTimeout(() => {
      if (deposit && deposit.state !== "moving" && deposit.state !== "late") onDismiss();
      setPane("evm");
      setFees(false);
      setErrors({});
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
    else dots.leave(y, stage === "arrived");
  }, [dots, stage, address, error, y]);

  function choose(next: Pane) {
    if (next === pane) return;
    setPane(next);
    setCopied("no");
    setWarned(false);
    // Coming back to one that failed asks again.
    if (next !== "elysium" && errors[next]) void ask(next);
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
    if (!prices) void loadPrices();
  }

  const back = stage === "fees" ? () => setFees(false) : offered && deposit && deposit.state !== "arrived" ? onDismiss : null;
  const title = stage === "send" ? (own ? "Send USDC" : "Send USDC or USDT") : TITLE[stage];
  const covered = !!quote && isFree(EXAMPLE_MICROS, quote.arriveMicros);
  const line = own
    ? "Only USDC, only on Elysium"
    : (error ?? (!quote ? "Getting your address" : covered ? `Send $${EXAMPLE_DOLLARS}, get $${EXAMPLE_DOLLARS}` : `Send $${EXAMPLE_DOLLARS} on ${ROUTE_NETWORK[quote.route].name}, get ~${cents(quote.arriveMicros)}`));
  const under = own || !quote ? "" : covered ? "Free. Rivaly covers the fee." : takes(quote.seconds);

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
          <div className="no-scrollbar max-h-[92dvh] overflow-y-auto overflow-x-hidden overscroll-contain pb-[env(safe-area-inset-bottom)]">
            {/* A little smaller on a short screen, so the button and the networks show without scrolling. */}
            <div className="relative overflow-hidden [@media(max-height:650px)]:[zoom:0.88] [@media(max-height:570px)_and_(pointer:fine)]:[zoom:0.8] transition-[height] duration-[420ms] ease-drawer" style={{ height: layout.height }}>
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
                <Fees prices={prices} />
              ) : (
                <>
                  {stage === "send" && <NetworkTabs value={pane} onChange={choose} />}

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
                    ) : (
                      <>
                        {copied === "failed" && address ? (
                          <p className="flex h-6 select-all items-center justify-center text-micro tabular-nums text-foreground">{address}</p>
                        ) : (
                          <p role={error ? "alert" : undefined} className={`flex h-6 items-center justify-center whitespace-nowrap text-body-lg tabular-nums max-[359px]:text-body ${quote || own ? "font-semibold text-foreground" : "text-secondary"}`}>
                            <SwapText>{line}</SwapText>
                          </p>
                        )}
                        <p className={`mt-0.5 flex h-6 items-center justify-center whitespace-nowrap text-body ${covered ? "font-medium text-yes-ink" : "text-secondary"}`}>
                          <SwapText>{own ? "No fee" : under}</SwapText>
                        </p>
                        <Button
                          variant={error ? "secondary" : "primary"}
                          size="cta"
                          className="mt-6 tabular-nums"
                          disabled={!address && !error}
                          onClick={() => {
                            if (error && !own) void ask(pane);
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
                                  {here.slice(0, SHOWN).map((n) => (
                                    <NetworkLogo key={n.id} id={n.id} name={n.name} size={20} />
                                  ))}
                                </span>
                                {here.length > SHOWN && <span className="-ml-1 tabular-nums">+{here.length - SHOWN}</span>}
                                <span className="text-foreground">{here.length > SHOWN ? "See all" : "Details"} ›</span>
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
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div
      role="radiogroup"
      aria-label="Network"
      className="absolute inset-x-6 top-20 grid h-11 grid-cols-3 rounded-card bg-surface-elevated p-1"
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const next = (at + step + PANES.length) % PANES.length;
        onChange(PANES[next].id);
        refs.current[next]?.focus();
      }}
    >
      <span aria-hidden className="absolute bottom-1 left-1 top-1 w-[calc((100%-8px)/3)] rounded-control bg-overlay-2 transition-transform duration-[260ms] ease-drawer" style={{ transform: `translateX(${at * 100}%)` }} />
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
          onClick={() => onChange(p.id)}
          className={`relative rounded-control text-label transition-colors duration-150 ${p.id === value ? "text-foreground" : "text-secondary hover:text-foreground"}`}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}

function Fees({ prices }: { prices: RelayPrices | null }) {
  const rows = [
    ...RELAY_NETWORKS.map((n) => ({ id: n.id, name: n.name, coins: n.coins, from: `From $${n.min}`, micros: prices?.[n.id] })),
    { id: "elysium" as const, name: "Elysium", coins: "USDC only", from: "Any amount", micros: EXAMPLE_MICROS },
  ];
  // Free is said once at the top, so only when it's true of every one of them.
  const free = rows.every((r) => r.micros !== undefined && isFree(EXAMPLE_MICROS, r.micros));
  return (
    <div className="absolute inset-x-6 top-20">
      <p className="flex justify-between text-label text-secondary">
        <span>{free ? "Send from any of these" : `Send $${EXAMPLE_DOLLARS} from`}</span>
        <span className={free ? "font-medium text-yes-ink" : ""}>{free ? `Free up to $${FREE_UP_TO}` : "Get about"}</span>
      </p>
      <ul className="mt-3">
        {rows.map((r) => (
          <li key={r.id} className="flex h-10 items-center gap-3 text-body-lg text-foreground">
            <NetworkLogo id={r.id} size={28} />
            {r.name}
            {r.coins && <span className="text-label text-secondary">{r.coins}</span>}
            <span className="ml-auto tabular-nums text-secondary">{free ? r.from : r.micros ? cents(r.micros) : prices ? "–" : <span aria-label="Loading" className="block h-3 w-12 rounded-full bg-overlay-2" />}</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-label text-secondary">
        Don’t send from KuCoin, MEXC, HTX or Kraken.
        <br />
        {!free && "At least $2, or $3 on Ethereum. "}Other coins can be lost.
        <br />
        Moved by Relay.{" "}
        <Link href="/terms#wallet" className="underline underline-offset-2 hover:text-foreground">
          Terms
        </Link>
      </p>
    </div>
  );
}

function Progress({ deposit, onClose, onAgain }: { deposit: RelayDeposit; onClose: () => void; onAgain: (() => void) | null }) {
  const { state, arrivedMicros, id } = deposit;
  return (
    <>
      {state === "arrived" && arrivedMicros !== null && <LandedAmount micros={arrivedMicros} />}
      <p role="status" className={`flex h-6 items-center justify-center whitespace-nowrap text-body text-secondary ${state === "arrived" ? "mt-3" : ""}`}>
        <SwapText>{LINE[state]}</SwapText>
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
