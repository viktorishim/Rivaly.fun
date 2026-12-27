"use client";

import { useEffect, useRef, useState } from "react";
import { saveWithdrawPin } from "@/app/wallet/elysium-withdraw-actions";
import { ChoosePinStep, IdentityStep } from "@/components/wallet/withdraw-pin-steps";
import { dynamic, useDynamicState } from "@/lib/wallet/dynamic-bridge";

const RETURN_WAIT_MS = 20_000;

/**
 * Making or changing the withdrawal PIN from inside a tip, with the withdraw
 * sheet's own screens. Google sign-ins confirm it's them first, because on
 * phones that leaves the page and a typed PIN is never stored for the trip.
 */
export function PinSetup({ change, returning, onLeave, onStay, onSaved, onHasPin }: { change: boolean; /** Back from Google: its answer is on the way. */ returning: boolean; /** About to leave for Google. */ onLeave: () => void; /** Google answered without leaving. */ onStay: () => void; onSaved: (pin: string, waitUntil: string | null) => void; onHasPin: () => void }) {
  const { identity, load } = useDynamicState();
  const [view, setView] = useState<"choose" | "again" | "identity">(change || returning || identity?.kind === "google" ? "identity" : "choose");
  const [busy, setBusy] = useState(returning);
  const [error, setError] = useState<string | null>(null);
  const [codeSent, setCodeSent] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Never on screen or in storage, and gone when this closes.
  const chosen = useRef<string | null>(null);
  const proof = useRef<string | null>(null);
  const alive = useRef(true);

  function show(next: typeof view, message: string | null = null) {
    setError(message);
    setAttempt((n) => n + 1);
    setView(next);
  }

  useEffect(() => {
    alive.current = true;
    if (returning)
      void (async () => {
        const deadline = Date.now() + RETURN_WAIT_MS;
        let held: string | null = null;
        while (alive.current && !(held = dynamic.heldIdentityProof()) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 400));
        if (!alive.current) return;
        setBusy(false);
        proof.current = held;
        if (held) setView("choose");
        else setError("Google didn't confirm it. Try again.");
      })();
    return () => {
      alive.current = false;
    };
  }, [returning]);

  async function save() {
    if (!chosen.current || !proof.current) return;
    setBusy(true);
    const res = await saveWithdrawPin(chosen.current, proof.current, change).catch(() => null);
    if (!alive.current) return;
    setBusy(false);
    if (res?.ok) return onSaved(chosen.current, res.waitUntil);
    if (res?.hasPin) return onHasPin();
    if (res?.checkAgain) {
      proof.current = null;
      setCodeSent(false);
      return show("identity", res.error);
    }
    chosen.current = null;
    show("choose", res?.error ?? "Couldn't save your PIN. Try again.");
  }

  async function identified(token: string) {
    proof.current = token;
    if (chosen.current) await save();
    else show("choose");
  }

  async function start() {
    if (!identity || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (identity.kind === "email") {
        const sent = await dynamic.sendIdentityCode();
        if (!alive.current) return;
        setCodeSent(sent || codeSent);
        setAttempt((n) => n + 1);
        if (!sent) setError("Couldn't send the code. Try again in a moment.");
        return;
      }
      if (identity.kind === "google") onLeave();
      const got = await dynamic.askWalletOrGoogle();
      if (!alive.current) return;
      onStay();
      if (got) await identified(got);
      else setError(identity.kind === "google" ? "Google didn't confirm it. Try again." : "Your wallet didn't approve it. Try again.");
    } catch {
      if (alive.current) setError("Couldn't confirm it's you. Try again.");
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function code(typed: string) {
    setBusy(true);
    setError(null);
    const got = await dynamic.checkIdentityCode(typed).catch(() => null);
    if (!alive.current) return;
    if (got) await identified(got);
    else show("identity", "That code didn't work. Check it, or send a new one.");
    if (alive.current) setBusy(false);
  }

  if (view === "identity") return <IdentityStep check={identity} ready={load === "ready"} change={change} codeSent={codeSent} busy={busy} error={error} attempt={attempt} onStart={() => void start()} onCode={(c) => void code(c)} />;
  return (
    <ChoosePinStep
      again={view === "again"}
      change={change}
      busy={busy}
      error={error}
      attempt={attempt}
      onPin={(pin) => {
        if (view === "choose") {
          chosen.current = pin;
          return show("again");
        }
        if (pin !== chosen.current) {
          chosen.current = null;
          return show("choose", "Those didn't match. Choose your PIN again.");
        }
        if (proof.current) void save();
        else show("identity");
      }}
    />
  );
}
