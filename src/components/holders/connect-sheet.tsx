"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { EIP1193Provider, Hex } from "viem";
import { askWallet, proveWallet } from "@/app/holders/actions";
import { BottomSheet } from "@/components/bottom-sheet";
import { Button } from "@/components/ui";
import type { Holding } from "@/lib/holders/check";
import { siteUrl } from "@/lib/site";
import { TOKEN } from "@/lib/token";
import { anotherAccount, onAccountSwitch, sharedAccount } from "@/lib/wallet/pick-account";
import { useBrowserWallets, type BrowserWallet } from "@/lib/wallet/use-browser-wallets";

// Showing that a wallet outside Rivaly is yours:
//   choose a wallet → check it's the right account → sign a free message
//
// Connecting and signing are separate taps, so the account is seen before it's
// signed for.

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const OFFLINE = "We couldn’t reach Rivaly. Check your connection and try again.";
const toHex = (s: string) => `0x${[...new TextEncoder().encode(s)].map((b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;

function walletProblem(e: unknown): string {
  const code = (e as { code?: number } | null)?.code;
  if (code === 4001) return "You cancelled it in your wallet. Nothing was saved.";
  if (code === -32002) return "Your wallet is already waiting for you. Open it to carry on.";
  return "Your wallet didn’t answer. Open it and try again.";
}

interface Picked {
  name: string;
  provider: EIP1193Provider;
  address: string;
  message: string;
  /** Whole $RIVALY in it, or null if it couldn't be read. */
  held: number | null;
}

export function ConnectSheet({ open, onClose, onProved }: { open: boolean; onClose: () => void; onProved: (holding: Holding) => void }) {
  const wallets = useBrowserWallets();
  const [picked, setPicked] = useState<Picked | null>(null);
  /** What we're waiting for: a wallet's name, "another" or "sign". */
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  /** Only the latest account asked about counts. */
  const turn = useRef(0);
  /** Asks go one at a time: the account only keeps the last message written. */
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const signing = useRef(false);

  async function look(at: Omit<Picked, "message" | "held">) {
    const mine = ++turn.current;
    const asking = line.current.then(() => (mine === turn.current ? askWallet(at.address).catch(() => ({ ok: false, error: OFFLINE }) as const) : null));
    line.current = asking;
    const asked = await asking;
    if (!asked || mine !== turn.current) return;
    if (asked.ok) return setPicked({ ...at, message: asked.message, held: asked.held });
    setPicked(null);
    setProblem(asked.error);
  }

  const provider = picked?.provider;
  const name = picked?.name;
  useEffect(() => {
    if (!provider || !name) return;
    return onAccountSwitch(provider, (address) => {
      if (signing.current) return;
      setProblem(null);
      void look({ name, provider, address });
    });
  }, [provider, name]);

  /** Runs one step, saying what went wrong in words. */
  async function step(what: string, run: () => Promise<void>) {
    setBusy(what);
    setProblem(null);
    try {
      await run();
    } catch (e) {
      setProblem(walletProblem(e));
    }
    setBusy(null);
  }

  const connect = (w: BrowserWallet) =>
    step(w.name, async () => {
      const address = await sharedAccount(w.provider);
      if (address) await look({ name: w.name, provider: w.provider, address });
    });

  function back() {
    turn.current++;
    setPicked(null);
    setProblem(null);
  }

  const another = () => {
    if (!picked) return;
    void step("another", async () => {
      try {
        const address = await anotherAccount(picked.provider);
        if (address) await look({ name: picked.name, provider: picked.provider, address });
      } catch (e) {
        // It may have forgotten this page already, so start from the list.
        back();
        throw e;
      }
    });
  };

  const sign = () =>
    picked &&
    step("sign", async () => {
      signing.current = true;
      const signature = await picked.provider.request({ method: "personal_sign", params: [toHex(picked.message), picked.address as Hex] }).finally(() => (signing.current = false));
      const r = await proveWallet(signature).catch(() => ({ ok: false, error: OFFLINE }) as const);
      if (!r.ok) {
        setProblem(r.error);
        // Each message works once, so a second try needs a new one.
        return look(picked);
      }
      back();
      onProved(r);
    });

  function shut() {
    back();
    onClose();
  }

  const said = (
    <p role="alert" className="mt-3 min-h-5 text-pretty text-body text-no-ink">
      {problem}
    </p>
  );

  return (
    <BottomSheet open={open} onClose={shut} title={picked ? "Is this the right one?" : "Connect a wallet"} onBack={picked ? back : undefined}>
      {picked ? (
        <div>
          <div className="rounded-card bg-surface-elevated p-4">
            <p className="text-body text-secondary">{picked.name}</p>
            <p className="mt-1 font-display text-title-1 font-bold tabular-nums text-foreground">{short(picked.address)}</p>
            {picked.held !== null && (
              <p className="mt-1 text-body tabular-nums text-secondary">
                Holds {picked.held.toLocaleString("en-GB")} {TOKEN.symbol}
              </p>
            )}
          </div>
          <p className="mt-4 text-pretty text-body text-secondary">You can also switch account in {picked.name}. It changes here too.</p>
          {said}
          <div className="mt-2 flex flex-col gap-2">
            <Button variant="inverse" size="cta" pending={busy === "sign"} disabled={busy !== null} onClick={() => void sign()}>
              {busy === "sign" ? "Carry on in your wallet" : "Sign to confirm"}
            </Button>
            <Button size="cta" pending={busy === "another"} disabled={busy !== null} onClick={another}>
              {busy === "another" ? "Choose it in your wallet" : "Use another account"}
            </Button>
          </div>
        </div>
      ) : wallets.length > 0 ? (
        <div>
          <div className="divide-y divide-line overflow-hidden rounded-card bg-surface-elevated">
            {wallets.map((w) => (
              <Choice key={w.name} onClick={() => void connect(w)} busy={busy === w.name} disabled={busy !== null} icon={w.icon}>
                {w.name}
              </Choice>
            ))}
          </div>
          {said}
          <p className="mt-1 text-pretty text-body text-secondary">You only sign a free message. Your wallet may say Rivaly is new, so check the address is rivaly.fun.</p>
        </div>
      ) : (
        <div>
          <p className="text-pretty text-body-lg font-normal text-secondary">Open this page in your wallet app&rsquo;s own browser, sign in to Rivaly there, and connect.</p>
          {said}
          <Button
            variant="inverse"
            size="cta"
            className="mt-2"
            onClick={() =>
              void navigator.clipboard
                .writeText(siteUrl("/holders"))
                .then(() => setCopied(true))
                .catch(() => setProblem(`Type ${siteUrl("/holders").replace("https://www.", "")} into your wallet’s browser.`))
            }
          >
            {copied ? "Link copied" : "Copy the link"}
          </Button>
        </div>
      )}
    </BottomSheet>
  );
}

function Choice({ onClick, busy, disabled, icon, children }: { onClick: () => void; busy: boolean; disabled: boolean; icon: string | null; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="press-row flex min-h-16 w-full items-center gap-3 px-4 text-left text-body-lg font-semibold text-foreground disabled:opacity-60">
      {icon && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={icon} alt="" className="h-8 w-8 rounded-tag" />
      )}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {busy && <span className="text-body font-normal text-secondary">Open your wallet</span>}
    </button>
  );
}
