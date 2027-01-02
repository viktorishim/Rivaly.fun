"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { checkHolding, removeWallet } from "@/app/holders/actions";
import { useCurrentUser } from "@/components/current-user-provider";
import { Button, ButtonLink } from "@/components/ui";
import { buttonClasses } from "@/components/ui/button";
import type { Holding, Outcome } from "@/lib/holders/check";
import { bringIntoView } from "@/lib/bring-into-view";
import { siteUrl } from "@/lib/site";
import { HOLDER_MIN, TOKEN } from "@/lib/token";
import { useBrowserWallets } from "@/lib/wallet/use-browser-wallets";
import coin from "./coin-face.webp";
import { ConnectSheet } from "./connect-sheet";

// Shows whether this account holds $RIVALY. The Rivaly wallet is looked at as
// soon as the page opens; another wallet is added by signing a free message.

const amount = (n: number) => n.toLocaleString("en-GB");
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const OFFLINE = "We couldn’t reach Rivaly. Check your connection and try again.";
const card = "rounded-card p-5 md:p-8";

export function HolderCheck() {
  const user = useCurrentUser();
  const wallets = useBrowserWallets();
  const [holding, setHolding] = useState<Holding | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [round, setRound] = useState(0);
  const id = user?.id;

  useEffect(() => {
    if (!id) return;
    let left = false;
    checkHolding()
      .catch(() => ({ ok: false, error: OFFLINE }) as const)
      .then((r) => {
        if (left) return;
        if (r.ok) setHolding(r);
        else setProblem(r.error);
      });
    return () => {
      left = true;
    };
  }, [id, round]);

  const take = (r: Outcome<Holding>) => (r.ok ? setHolding(r) : setProblem(r.error));

  async function remove() {
    setRemoving(true);
    setProblem(null);
    take(await removeWallet().catch(() => ({ ok: false, error: OFFLINE }) as const));
    setRemoving(false);
  }

  if (!user) {
    return (
      <div className={`${card} flex flex-col items-start bg-surface edge`}>
        <Coin />
        <h3 className="mt-4 font-display text-title-2 md:text-title-1">Do you hold {TOKEN.symbol}?</h3>
        <p className="mt-2 max-w-sm text-pretty text-body-lg font-normal text-secondary">Sign up or sign in, and we&rsquo;ll look in your Rivaly wallet. If it&rsquo;s in another wallet, you can connect that one.</p>
        <ButtonLink href="/login?next=/holders" variant="inverse" size="lg" className="mt-6">
          Sign up to check
        </ButtonLink>
      </div>
    );
  }

  const said = problem && (
    <p ref={bringIntoView} role="alert" className="mt-4 scroll-mb-28 text-pretty text-body font-semibold">
      {problem}
    </p>
  );
  const linked = holding?.outside && (
    <p className="mt-4 flex flex-wrap items-center gap-x-3 text-body font-normal">
      <span>Your other wallet: {short(holding.outside)}</span>
      <button type="button" onClick={() => void remove()} disabled={removing} className="press min-h-11 font-semibold underline underline-offset-4 disabled:opacity-60">
        {removing ? "Removing" : "Remove it"}
      </button>
    </p>
  );

  if (!holding) {
    return (
      <div className={`${card} flex min-h-64 flex-col items-start bg-surface edge`} aria-busy={!problem}>
        <Coin />
        <h3 className="mt-4 font-display text-title-2 md:text-title-1">{problem ? "That didn’t work" : "Looking in your wallet"}</h3>
        {said}
        {problem && (
          <Button
            variant="inverse"
            size="lg"
            className="mt-6"
            onClick={() => {
              setProblem(null);
              setRound((n) => n + 1);
            }}
          >
            Try again
          </Button>
        )}
      </div>
    );
  }

  if (holding.holder) {
    return (
      <div className={`${card} relative overflow-hidden bg-money text-white`} role="status">
        <Image src={coin} alt="" sizes="224px" className="absolute -right-8 -top-8 h-40 w-40 md:-right-6 md:top-1/2 md:h-56 md:w-56 md:-translate-y-1/2" />
        <div className="relative max-w-[70%] md:max-w-[60%]">
          <h3 className="font-display text-title-1 md:text-display">You&rsquo;re a holder</h3>
          <p className="mt-3 text-body-lg font-normal">
            {amount(holding.held)} {TOKEN.symbol} found.
          </p>
          <a href="#perk-badge" className={buttonClasses({ variant: "inverse", size: "lg", className: "mt-6" })}>
            Wear the coin
          </a>
          {linked}
          {said}
        </div>
      </div>
    );
  }

  return (
    <div className={`${card} bg-surface edge`}>
      <h3 className="text-balance font-display text-title-2 md:text-title-1">{holding.held > 0 ? "Not enough yet" : `No ${TOKEN.symbol} found yet`}</h3>
      <p className="mt-2 text-pretty text-body-lg font-normal text-secondary">
        {holding.held > 0 ? `We found ${amount(holding.held)}. ` : `We looked in your ${holding.outside ? "wallets" : "Rivaly wallet"}. `}
        Holders need {amount(HOLDER_MIN)} {TOKEN.symbol}.
      </p>
      {linked}
      <h4 className="mt-6 font-display text-title-3">{holding.outside ? "Use a different wallet" : "Is it in another wallet?"}</h4>
      {wallets.length > 0 ? (
        <>
          <p className="mt-1 text-pretty text-body text-secondary">Sign a free message to show it&rsquo;s yours. It moves no money.</p>
          <Button variant="inverse" size="lg" full className="mt-4" onClick={() => setConnecting(true)}>
            Connect a wallet
          </Button>
        </>
      ) : (
        <>
          <p className="mt-1 text-pretty text-body text-secondary">Open this page in the browser inside your wallet app, sign in to Rivaly there, and connect.</p>
          <Button
            size="lg"
            className="mt-4"
            onClick={() =>
              void navigator.clipboard
                .writeText(siteUrl("/holders"))
                .then(() => setCopied(true))
                .catch(() => setProblem(`Type ${siteUrl("/holders").replace("https://www.", "")} into your wallet’s browser.`))
            }
          >
            {copied ? "Link copied" : "Copy the link"}
          </Button>
        </>
      )}
      {said}
      <ConnectSheet
        open={connecting}
        wallets={wallets}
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

const Coin = () => <Image src={coin} alt="" sizes="80px" className="-ml-1 h-20 w-20" />;
