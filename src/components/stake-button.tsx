"use client";

import type { StakePhase } from "@/lib/escrow/use-stake";
import { SlideToConfirm } from "@/components/ui/slide-to-confirm";

const STEPS: Record<Exclude<StakePhase, "idle">, { label: string; fill: number }> = {
  preparing: { label: "Preparing your stake…", fill: 0.25 },
  confirm: { label: "Signing…", fill: 0.55 },
  locking: { label: "Locking your stake…", fill: 0.85 },
  checking: { label: "Checking your stake…", fill: 0.9 },
  done: { label: "Locked", fill: 1 },
};

/**
 * The money button. Idle it's the side's colour and the call to action; once
 * tapped it narrates the real stake — preparing, signing (the slide is the
 * confirmation: Dynamic's own confirm screen is off), locking on-chain,
 * locked — with a ring that fills per step and spins until the stake is locked.
 *
 * With `slide`, the ready-to-stake state is a slide-to-confirm instead of a
 * tap: money moves on a deliberate gesture. Everything else (sign in,
 * reconnect, a problem to fix) stays a plain tap.
 *
 * When signing drags on (`slow`), the label says the wallet is still opening
 * and a line underneath asks for patience, so a wait never looks like a hang.
 */
export function StakeButton({
  phase,
  color,
  disabled,
  onClick,
  onStart,
  slide,
  slow = false,
  children,
}: {
  phase: StakePhase;
  color: string;
  disabled?: boolean;
  onClick: () => void;
  /** The slide has started (not yet confirmed): a chance to get ready early. */
  onStart?: () => void;
  /** Ready to move money: confirm by sliding, not tapping. */
  slide?: boolean;
  /** Signing is taking longer than usual: say what's happening and what to do. */
  slow?: boolean;
  children: string;
}) {
  if (slide && !disabled && phase === "idle") {
    return <SlideToConfirm label={children} onConfirm={onClick} onStart={onStart} track={color} knob="white" ink="white" />;
  }
  const step = phase === "idle" ? null : STEPS[phase];
  // Signing is in flight too (the wallet is working with Dynamic's servers),
  // so the ring keeps turning through it; only "done" is still.
  const busy = phase === "preparing" || phase === "confirm" || phase === "locking" || phase === "checking";
  const stillOpening = slow && phase === "confirm";
  const r = 8;
  const c = 2 * Math.PI * r;

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={onClick}
        disabled={disabled || phase !== "idle"}
        aria-live="polite"
        className="relative flex h-14 w-full items-center justify-center gap-2 overflow-hidden rounded-control px-5 text-body-lg font-semibold text-white transition-[transform,opacity] duration-100 ease-out active:scale-[0.97] disabled:cursor-default"
        style={{ background: color, opacity: disabled && phase === "idle" ? 0.4 : 1 }}
      >
        {step && (
          <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden className={busy ? "animate-spin" : undefined} style={{ animationDuration: "1.1s" }}>
            <circle cx="10" cy="10" r={r} fill="none" stroke="currentColor" strokeOpacity="0.3" strokeWidth="2" />
            <circle
              cx="10"
              cy="10"
              r={r}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={c}
              strokeDashoffset={c * (1 - step.fill)}
              transform="rotate(-90 10 10)"
              style={{ transition: "stroke-dashoffset 400ms cubic-bezier(0.23, 1, 0.32, 1)" }}
            />
            {phase === "done" && <path d="m6.5 10.3 2.3 2.2 4.7-4.8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />}
          </svg>
        )}
        <span>{stillOpening ? "Still opening your wallet…" : step ? step.label : children}</span>
        {phase === "done" && (
          <span
            aria-hidden
            className="coin-rise pointer-events-none absolute left-1/2 top-1/2 -ml-3 -mt-3 flex h-5 w-5 items-center justify-center rounded-full text-micro font-bold"
            style={{ background: "#2775CA", color: "#fff", boxShadow: "inset 0 0 0 1.5px rgba(255,255,255,0.55)" }}
          >
            $
          </span>
        )}
      </button>
      <p role="status" className="text-center text-caption text-secondary empty:hidden">
        {stillOpening ? "Keep this page open. Nothing has been sent yet." : phase === "checking" ? "The connection dropped. Finding out if it went through." : null}
      </p>
    </div>
  );
}
