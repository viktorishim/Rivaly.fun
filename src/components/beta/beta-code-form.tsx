"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { redeemBetaCode } from "@/app/beta/actions";
import { track } from "@/lib/analytics/track";
import { CODE_EXAMPLE } from "@/lib/beta/code";
import { dropCode, keptCode } from "@/lib/beta/sheet-store";
import { haptic } from "@/lib/haptics";
import { Button } from "../ui/button";
import { useBeta } from "./beta-provider";

/** The one place a code is typed. `onDone` runs once the account is in. */
export function BetaCodeForm({ initial, onDone, onSignIn }: { initial?: string; onDone: () => void; onSignIn?: () => void }) {
  const id = useId();
  const router = useRouter();
  const { unlocked } = useBeta();
  const [text, setText] = useState(() => initial ?? keptCode());
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending || !text.trim()) return;
    setError(null);
    start(async () => {
      const res = await redeemBetaCode(text).catch(() => ({ ok: false as const, error: "No connection. Try again.", signIn: false }));
      track("beta_code_entered", { ok: res.ok });
      if (res.ok) {
        dropCode();
        haptic("tick");
        unlocked();
        onDone();
        router.refresh();
        return;
      }
      if (res.signIn && onSignIn) onSignIn();
      setError(res.error);
    });
  }

  return (
    <form onSubmit={submit} noValidate>
      <label htmlFor={id} className="block text-label font-semibold text-foreground">
        Access code
      </label>
      <input
        id={id}
        value={text}
        onChange={(e) => {
          setText(e.target.value.toUpperCase());
          setError(null);
        }}
        placeholder={CODE_EXAMPLE}
        autoComplete="off"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        maxLength={300}
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-help`}
        className={`mt-2 h-14 w-full rounded-control bg-surface-elevated px-4 text-center text-title-3 tabular-nums text-foreground outline outline-[1.5px] -outline-offset-[1.5px] transition-[outline-color] duration-150 ease-out placeholder:text-tertiary ${
          error ? "outline-no" : "outline-line-strong focus:outline-foreground"
        }`}
      />
      <p id={`${id}-help`} role={error ? "alert" : undefined} className={`mt-2 text-caption ${error ? "text-no-ink" : "text-secondary"}`}>
        {error ?? "It works once and stays with this account."}
      </p>
      <Button type="submit" variant="primary" size="cta" className="mt-4" pending={pending} disabled={!text.trim()}>
        {pending ? "Checking" : "Unlock staking"}
      </Button>
    </form>
  );
}
