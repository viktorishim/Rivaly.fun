"use client";

import { useEffect, useState, type ReactNode } from "react";
import { checkHolding, removeWallet } from "@/app/holders/actions";
import { useCurrentUser } from "@/components/current-user-provider";
import { Button, ButtonLink } from "@/components/ui";
import { buttonClasses } from "@/components/ui/button";
import type { Holding, Outcome } from "@/lib/holders/check";
import { HOLDER_MIN, TOKEN, TOKEN_PAGE } from "@/lib/token";
import { ConnectSheet } from "./connect-sheet";
import { CoinMark } from "./holder-coin";
import { useCoin } from "./use-coin";

// How much $RIVALY this account holds, and where. The Rivaly wallet is looked at
// as soon as the page opens; one other wallet can be added.

const amount = (n: number) => n.toLocaleString("en-GB");
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const OFFLINE = "We couldn’t reach Rivaly. Check your connection and try again.";

export function HolderCheck() {
  const user = useCurrentUser();
  const coin = useCoin();
  const [holding, setHolding] = useState<Holding | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [round, setRound] = useState(0);
  const id = user?.id;

  useEffect(() => {
    if (!id) return;
    let left = false;
    checkHolding()
      .catch(() => ({ ok: false, error: OFFLINE }) as const)
      .then((r) => {
        if (left) return;
        if (r.ok) {
          setHolding(r);
          setProblem(null);
        } else setProblem(r.error);
      });
    return () => {
      left = true;
    };
  }, [id, round]);

  // Back from buying or moving some: look again, so the page is already right.
  useEffect(() => {
    if (!id) return;
    let away = 0;
    const turned = () => {
      if (document.hidden) away = Date.now();
      else if (away && Date.now() - away > 5000) setRound((n) => n + 1);
    };
    document.addEventListener("visibilitychange", turned);
    return () => document.removeEventListener("visibilitychange", turned);
  }, [id]);

  async function remove() {
    setRemoving(true);
    setProblem(null);
    const r: Outcome<Holding> = await removeWallet().catch(() => ({ ok: false, error: OFFLINE }) as const);
    if (r.ok) setHolding(r);
    else setProblem(r.error);
    setRemoving(false);
  }

  if (!user) {
    return (
      <ButtonLink href="/login?next=/holders" variant="inverse" size="lg">
        Sign up to check
      </ButtonLink>
    );
  }

  const enough = holding?.holder === true;
  const wearing = enough && coin.wearing;
  const wrong = problem ?? coin.problem;
  return (
    <div className="rounded-card bg-surface text-left edge" aria-busy={!holding && !problem}>
      <div className="p-5 md:px-6" role="status">
        <p className="text-body text-secondary">You hold</p>
        <p className="mt-1 flex h-11 items-center gap-2 font-display text-display font-bold tabular-nums text-foreground">
          {holding ? (
            <>
              <span className="min-w-0 truncate">{amount(holding.held)}</span>
              <CoinMark className="h-8 w-8" />
            </>
          ) : (
            <span className="text-tertiary">{problem ? "–" : "0"}</span>
          )}
        </p>
        <div className="mt-1 flex min-h-10 items-center justify-between gap-2">
          <p className={`text-body ${enough ? "font-semibold text-money-ink" : "text-secondary"}`}>
            {!holding ? (problem ? "We couldn’t check" : "Looking in your wallet") : wearing ? "You’re wearing the coin" : enough ? "You’re a holder" : `You need ${amount(HOLDER_MIN)}`}
          </p>
          {enough && (
            <Button variant={wearing ? "secondary" : "money"} pending={coin.busy} onClick={() => void coin.change(!wearing)} className="shrink-0">
              {wearing ? "Take it off" : "Wear the coin"}
            </Button>
          )}
          {holding && !enough && (
            <a href={TOKEN_PAGE} target="_blank" rel="noopener noreferrer" aria-label={`Get ${TOKEN.symbol} on ${TOKEN.venue}, opens in a new tab`} className={buttonClasses({ className: "shrink-0" })}>
              Get {TOKEN.symbol}
              <Out />
            </a>
          )}
        </div>
      </div>
      {holding && (
        <div className="divide-y divide-line border-t border-line">
          <Row title="Rivaly wallet" line={`${amount(holding.inRivaly)} ${TOKEN.symbol}`} />
          <Row
            title={holding.outside ? "Your other wallet" : "Another wallet"}
            line={
              holding.outside ? (
                <>
                  {short(holding.outside)}{" "}
                  <button type="button" onClick={() => void remove()} disabled={removing} className="press -my-3 inline-flex h-11 items-center pl-2 underline underline-offset-4 hover:text-foreground disabled:opacity-60">
                    {removing ? "Removing" : "Remove"}
                  </button>
                </>
              ) : (
                "Rabby, MetaMask and others"
              )
            }
          >
            <Button onClick={() => setConnecting(true)}>{holding.outside ? "Change" : "Connect"}</Button>
          </Row>
        </div>
      )}
      {wrong && (
        <div className="flex items-center justify-between gap-4 border-t border-line px-5 py-4 md:px-6">
          <p role="alert" className="text-pretty text-body text-foreground">
            {wrong}
          </p>
          {!holding && (
            <Button
              onClick={() => {
                setProblem(null);
                setRound((n) => n + 1);
              }}
            >
              Try again
            </Button>
          )}
        </div>
      )}
      <ConnectSheet
        open={connecting}
        onClose={() => setConnecting(false)}
        onProved={(h) => {
          setHolding(h);
          setProblem(null);
          setConnecting(false);
        }}
      />
    </div>
  );
}

const Out = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden fill="none" className="text-secondary">
    <path d="M4 10 10 4M5 4h5v5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

function Row({ title, line, children }: { title: string; line: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-20 items-center justify-between gap-4 px-5 py-4 md:px-6">
      <div className="min-w-0">
        <p className="text-body-lg font-semibold text-foreground">{title}</p>
        <p className="text-body tabular-nums text-secondary">{line}</p>
      </div>
      {children}
    </div>
  );
}
