"use client";

import { useEffect, useState } from "react";
import { openAuthModal } from "@/lib/auth-modal-store";
import { readCode } from "@/lib/beta/code";
import { keepCode, keptCode } from "@/lib/beta/sheet-store";
import { useCurrentUser } from "../current-user-provider";
import { Button, ButtonLink } from "../ui/button";
import { Skeleton } from "../ui/surfaces";
import { BetaCodeForm } from "./beta-code-form";
import { NoCode } from "./beta-sheet";

/** code: needs one · early: has one, real money not open yet · in: can stake · open: nobody needs one */
export type BetaPageState = "code" | "early" | "in" | "open";

const STEPS = [
  { title: "Enter your code", body: "It unlocks staking on your account. It works once, so keep it to yourself." },
  { title: "Add USDC", body: "Send USDC on the Elysium network to your Rivaly wallet. You can withdraw it whenever you like." },
  { title: "Pick a side", body: "Join a room or create your own, from $1. Winners are paid to their wallets automatically." },
] as const;

export function BetaPage({ state }: { state: BetaPageState }) {
  const me = useCurrentUser();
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
  if (state === "in") return <Done title="You're in" body="Your account can stake. Add USDC to your wallet, then pick a side." />;
  if (state === "early" || done) return <Done title="You're in" body="Your account is on the list. You can stake as soon as real-money rooms open." early />;

  return (
    <>
      <h1 className="text-title-1 font-display text-foreground md:text-display">Enter your access code</h1>
      <p className="mt-3 text-body text-secondary">Rivaly is in private beta. Anyone can look around, and a code lets you stake real money.</p>

      <div className="mt-6">
        {code === null ? (
          <Skeleton className="h-44 rounded-card" />
        ) : me ? (
          <BetaCodeForm initial={code} onDone={() => setDone(true)} onSignIn={() => openAuthModal({ next: "/beta" })} />
        ) : (
          <>
            {code && (
              <p className="mb-4 rounded-control bg-surface px-4 py-3 text-center text-title-3 tabular-nums text-foreground edge">{code}</p>
            )}
            <Button variant="primary" size="cta" onClick={() => openAuthModal({ next: "/beta" })}>
              {code ? "Sign in to use this code" : "Sign in to enter your code"}
            </Button>
            <p className="mt-2 text-center text-caption text-secondary">New here? The same button creates your account.</p>
          </>
        )}
      </div>

      <h2 className="mt-10 text-title-3 font-display text-foreground">What happens next</h2>
      <ol className="mt-4 flex flex-col gap-5">
        {STEPS.map((s, i) => (
          <li key={s.title} className="flex gap-4">
            <span aria-hidden className="w-5 shrink-0 text-title-3 font-display tabular-nums text-tertiary">
              {i + 1}
            </span>
            <div>
              <p className="text-body font-semibold text-foreground">{s.title}</p>
              <p className="mt-0.5 text-body text-secondary">{s.body}</p>
            </div>
          </li>
        ))}
      </ol>
      <div className="mt-8 border-t border-line pt-4">
        <NoCode />
      </div>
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

function Done({ title, body, early = false }: { title: string; body: string; early?: boolean }) {
  return (
    <div role="status">
      <h1 className="text-title-1 font-display text-foreground md:text-display">{title}</h1>
      <p className="mt-3 text-body text-secondary">{body}</p>
      <div className="mt-6 flex flex-col gap-3">
        <ButtonLink variant="primary" size="cta" href="/rooms">
          See the rooms
        </ButtonLink>
        {!early && (
          <ButtonLink size="lg" full href="/wallet">
            Open your wallet
          </ButtonLink>
        )}
      </div>
    </div>
  );
}
