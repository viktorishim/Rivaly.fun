"use client";

import type { ReactNode } from "react";
import { Button, CodeInput } from "@/components/ui";
import { COMPANY } from "@/lib/company";
import type { IdentityCheck } from "@/lib/wallet/dynamic-bridge";
import { PIN_LENGTH } from "@/lib/withdraw-pin/types";

// The withdrawal PIN's screens, inside the withdraw sheet. They only draw:
// which one shows, and what happens next, is withdraw-sheet.tsx.

function Step({ title, body, error, children }: { title: string; body: ReactNode; error?: string | null; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-5 text-center">
      <div className="flex flex-col gap-1">
        <h3 className="text-title-3 font-display text-foreground">{title}</h3>
        <p className="text-body text-secondary">{body}</p>
      </div>
      {children}
      {/* Announced as soon as it appears; always takes its line, so nothing jumps. */}
      <p role="alert" className="min-h-4 text-caption text-no-ink">
        {error}
      </p>
    </div>
  );
}

const shortAddress = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Every withdrawal after the first: the PIN, and the money goes. */
export function EnterPinStep({ amount, to, on, busy, error, attempt, onPin, onBack, onForgot }: { amount: string; to: string; on?: string; busy: boolean; error: string | null; attempt: number; onPin: (pin: string) => void; onBack: () => void; onForgot: () => void }) {
  return (
    <Step title="Enter your PIN" body={`Sends ${amount} ${to.startsWith("0x") ? `USDC to ${shortAddress(to)}` : `to ${to}`}${on ? ` on ${on}` : ""}`} error={error}>
      <CodeInput key={attempt} length={PIN_LENGTH} label="Withdrawal PIN" hidden disabled={busy} invalid={Boolean(error)} onComplete={onPin} />
      {busy ? (
        <p className="flex h-10 items-center text-body text-secondary">Sending…</p>
      ) : (
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onBack}>
            Back
          </Button>
          <Button variant="ghost" onClick={onForgot}>
            Forgot PIN?
          </Button>
        </div>
      )}
    </Step>
  );
}

/** Choosing a PIN: typed once, then again. */
export function ChoosePinStep({ again, change, busy, error, attempt, onPin }: { again: boolean; change: boolean; busy: boolean; error: string | null; attempt: number; onPin: (pin: string) => void }) {
  return (
    <Step
      title={again ? "Type it again" : change ? "Choose a new PIN" : "Create a withdrawal PIN"}
      body={again ? "So we know it's the one you meant." : "You'll need these 4 digits each time you withdraw. Staking never asks for them."}
      error={busy ? null : error}
    >
      <CodeInput key={`${again}-${attempt}`} length={PIN_LENGTH} label={again ? "Type your PIN again" : "New withdrawal PIN"} hidden disabled={busy} invalid={Boolean(error)} onComplete={onPin} />
      {busy && <p className="text-body text-secondary">Saving…</p>}
    </Step>
  );
}

const maskEmail = (email: string) => email.replace(/^(.)[^@]*/, "$1•••");

/** "Is it really you?": an email code, or their own wallet, or Google. */
export function IdentityStep({
  check,
  ready,
  change,
  codeSent,
  busy,
  error,
  attempt,
  onStart,
  onCode,
}: {
  check: IdentityCheck | null;
  /** False while sign-in is still loading. */
  ready: boolean;
  /** Changing a forgotten PIN: say what it costs before they start. */
  change: boolean;
  codeSent: boolean;
  busy: boolean;
  error: string | null;
  attempt: number;
  onStart: () => void;
  onCode: (code: string) => void;
}) {
  const wait = change ? "After you change your PIN, withdrawals wait 24 hours. Staking keeps working. " : "";
  if (!check) {
    return (
      <Step
        title="Confirm it's you"
        body={ready ? `We can't confirm this account from here. Email ${COMPANY.email} and we'll help.` : "Getting ready…"}
        error={error}
      />
    );
  }
  if (check.kind === "email" && codeSent) {
    return (
      <Step title="Check your email" body={`Enter the 6-digit code we sent to ${maskEmail(check.label)}`} error={error}>
        <CodeInput key={attempt} length={6} label="Code from your email" disabled={busy} invalid={Boolean(error)} onComplete={onCode} />
        <Button variant="ghost" onClick={onStart} disabled={busy}>
          {busy ? "Checking…" : "Send a new code"}
        </Button>
      </Step>
    );
  }
  const how = {
    email: { body: `We'll email a code to ${maskEmail(check.label)}.`, button: "Email me a code" },
    wallet: { body: `Approve a message in ${check.label}. It's free and moves no money.`, button: `Approve in ${check.label}` },
    google: { body: "Sign in to your Google account again.", button: "Continue with Google" },
  }[check.kind];
  return (
    <Step title="Confirm it's you" body={wait + how.body} error={error}>
      <Button variant="inverse" size="cta" pending={busy} onClick={onStart}>
        {how.button}
      </Button>
    </Step>
  );
}

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const dayAndTime = (iso: string) => `${new Date(iso).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}, ${time(iso)}`;

/** Three wrong PINs: an hour. */
export function LockedStep({ until, onForgot, onClose }: { until: string; onForgot: () => void; onClose: () => void }) {
  return (
    <Step title="Withdrawals are locked" body={`That was three wrong PINs. Try again at ${time(until)}. Your money is safe, and you can still stake.`}>
      <div className="flex w-full flex-col gap-2">
        <Button variant="inverse" size="cta" onClick={onClose}>
          OK
        </Button>
        <Button variant="ghost" onClick={onForgot}>
          Forgot PIN?
        </Button>
      </div>
    </Step>
  );
}

/** A changed PIN: 24 hours. */
export function WaitingStep({ until, justChanged, onClose }: { until: string; justChanged: boolean; onClose: () => void }) {
  return (
    <Step title={justChanged ? "PIN changed" : "Withdrawals are paused"} body={`${justChanged ? "To keep your money safe, withdrawals" : "You changed your PIN, so withdrawals"} open again on ${dayAndTime(until)}. You can still stake.`}>
      <Button variant="inverse" size="cta" onClick={onClose}>
        OK
      </Button>
    </Step>
  );
}
