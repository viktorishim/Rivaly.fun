"use client";

import { useEffect, useState } from "react";
import { openAuthModal } from "@/lib/auth-modal-store";
import { readCode } from "@/lib/beta/code";
import { keepCode, keptCode } from "@/lib/beta/sheet-store";
import { useCurrentUser } from "../current-user-provider";
import { Button, ButtonLink } from "../ui/button";
import { Skeleton } from "../ui/surfaces";
import { BetaCodeForm } from "./beta-code-form";
import { useBeta } from "./beta-provider";
import { NoCode } from "./beta-sheet";

/** code: needs one · early: has one, real money not open yet · in: can stake · open: nobody needs one */
export type BetaPageState = "code" | "early" | "in" | "open";

const NEXT = [
  { title: "Add USDC", body: "Send it on the Elysium network to your Rivaly wallet." },
  { title: "Pick a side", body: "Stake from $1. Winners are paid automatically." },
] as const;

export function BetaPage({ state }: { state: BetaPageState }) {
  const me = useCurrentUser();
  const { limited } = useBeta();
  const [done, setDone] = useState(false);
  // The code in the link: read once the page is in the browser, then taken
  // out of the address so it isn't shared along with it.
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => {
    const t = window.setTimeout(() => {
      const fromLink = readCode(decodeHash(window.location.hash));
      if (fromLink) {
        keepCode(fromLink);
        window.history.replaceState(window.history.state, "", window.location.pathname);
      }
      setCode(fromLink ?? keptCode());
    }, 0);
    return () => window.clearTimeout(t);
  }, []);

  if (state === "open") return <Done title="Rivaly is open to everyone" body="You don't need a code any more. Pick a match and take a side." />;
  if (state === "in" || (done && limited)) return <Done title="You're in" body="Your account can stake. Add USDC to your wallet, then pick a side." wallet />;
  if (state === "early" || done) return <Done title="You're in" body="Your account is on the list. You can stake as soon as real-money rooms open." />;

  return (
    <>
      <h1 className="text-title-1 font-display text-foreground md:text-display">Enter your access code</h1>
      <p className="mt-3 text-body text-secondary">Staking is in private beta. Your code works once and stays with your account.</p>

      <div className="mt-6">
        {code === null ? (
          <Skeleton className="h-32 rounded-card" />
        ) : me ? (
          <BetaCodeForm initial={code} onDone={() => setDone(true)} onSignIn={() => openAuthModal({ next: "/beta" })} />
        ) : (
          <>
            {code && (
              <p className="mb-3 flex h-14 items-center justify-center rounded-control bg-surface-elevated text-title-3 tabular-nums text-foreground edge-strong">{code}</p>
            )}
            <Button variant="primary" size="cta" onClick={() => openAuthModal({ next: "/beta" })}>
              {code ? "Sign in to use this code" : "Sign in to enter your code"}
            </Button>
            <p className="mt-2 text-center text-caption text-secondary">New here? This creates your account too.</p>
          </>
        )}
      </div>

      <NoCode />

      <h2 className="mt-12 text-title-3 font-display text-foreground">Once you&rsquo;re in</h2>
      <ol className="mt-3 divide-y divide-line border-y border-line">
        {NEXT.map((s) => (
          <li key={s.title} className="py-4">
            <p className="text-body font-semibold text-foreground">{s.title}</p>
            <p className="mt-0.5 text-label text-secondary">{s.body}</p>
          </li>
        ))}
      </ol>
    </>
  );
}

function decodeHash(hash: string): string {
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return hash.slice(1);
  }
}

function Done({ title, body, wallet = false }: { title: string; body: string; wallet?: boolean }) {
  return (
    <div role="status">
      <h1 className="text-title-1 font-display text-foreground md:text-display">{title}</h1>
      <p className="mt-3 text-body text-secondary">{body}</p>
      <div className="mt-6 flex flex-col gap-3">
        {wallet && (
          <ButtonLink variant="primary" size="cta" href="/wallet">
            Add USDC
          </ButtonLink>
        )}
        <ButtonLink variant={wallet ? undefined : "primary"} size="cta" href="/rooms">
          See the rooms
        </ButtonLink>
      </div>
    </div>
  );
}
