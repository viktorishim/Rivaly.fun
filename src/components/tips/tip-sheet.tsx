"use client";

import { HolderName } from "@/components/holders/holder-coin";
import { useEffect, useRef, useState } from "react";
import { unstable_isUnrecognizedActionError as isOutdatedPage, usePathname } from "next/navigation";
import { findTipPerson, prepareTipAction, submitTipAction } from "@/app/tips/actions";
import { BottomSheet } from "@/components/bottom-sheet";
import { useCurrentUser } from "@/components/current-user-provider";
import { Button, Chip } from "@/components/ui";
import { EnterPinStep, LockedStep, WaitingStep } from "@/components/wallet/withdraw-pin-steps";
import { SendError } from "@/lib/chain/sends";
import { haptic } from "@/lib/haptics";
import { openQuickDeposit } from "@/lib/quick-deposit-store";
import { signTipDraft } from "@/lib/tips/draft";
import { TIP_MAX_CENTS, TIP_NOTE_MAX, tipAmountProblem, tipArrivesCents, tipFeeCents, tipMoney } from "@/lib/tips/money";
import { clearTipResume, closeTip, openSlip, reopenTip, saveTipResume, useTipRequest, type TipFor, type TipRequest } from "@/lib/tips/store";
import { notifyWalletTransactionsChanged } from "@/lib/wallet/use-wallet-transactions";
import { useWallet } from "@/lib/wallet/wallet-context";
import { pinStepMessage, type PinStep } from "@/lib/withdraw-pin/types";
import { Face } from "./face";
import { FindPerson } from "./find-person";
import { PassTrack } from "./pass-track";
import { PinSetup } from "./pin-setup";
import { TipSlipHost } from "./tip-slip";

/** Mounted once, at the Nav root. */
export function TipHost() {
  const request = useTipRequest();
  useEffect(() => {
    const id = window.setTimeout(() => {
      reopenTip();
      const tip = window.location.pathname === "/notifications" && new URLSearchParams(window.location.search).get("tip");
      if (tip) openSlip(tip);
    }, 0);
    return () => window.clearTimeout(id);
  }, []);
  return (
    <>
      {request.n > 0 && <TipSheet key={request.n} request={request} />}
      <TipSlipHost />
    </>
  );
}

const PRESETS = [100, 500, 1000];
/** The amount, as large as it fits. */
const amountSize = (text: string) => (text.length > 4 ? "clamp(56px, 18vw, 76px)" : "clamp(72px, 26vw, 104px)");

type View = { at: "find" | "amount" | "enter" | "sent" } | { at: "setup"; change: boolean; returning: boolean } | { at: "locked" | "waiting"; until: string; changed?: boolean };

function readable(e: unknown): string {
  if (e instanceof SendError) return e.message;
  const text = (e instanceof Error ? e.message : String(e)).toLowerCase();
  if (/reject|denied|cancel/.test(text)) return "Cancelled. Nothing was sent.";
  console.error("[tips] failed", e);
  return "Something went wrong. Check your balance before you try again.";
}

// find someone → amount → slide your face to theirs → (PIN) → sent.
function TipSheet({ request }: { request: TipRequest }) {
  const profile = useCurrentUser();
  const pathname = usePathname();
  const { usdcBalance, hasLoaded, signingWallet, address, status, reconnect, refresh } = useWallet();
  const [person, setPerson] = useState<TipFor | null>(request.person);
  const [cents, setCents] = useState(request.resume?.cents ?? 500);
  /** What's typed when none of the set amounts fit; null while a set amount is picked. */
  const [typed, setTyped] = useState<string | null>(request.resume && !PRESETS.includes(request.resume.cents) ? String(request.resume.cents / 100) : null);
  const [note, setNote] = useState<string | null>(request.resume?.note || null);
  const [view, setView] = useState<View>(request.resume ? { at: "setup", change: request.resume.change, returning: true } : { at: person ? "amount" : "find" });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [outdated, setOutdated] = useState(false);
  const [cantReceive, setCantReceive] = useState(false);
  // A new try starts with the face back at the start and an empty PIN.
  const [attempt, setAttempt] = useState(0);
  const amountInput = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Opened from a profile or a message: the name and wallet as they are now.
  const givenId = request.person?.id;
  useEffect(() => {
    if (!givenId) return;
    let live = true;
    void findTipPerson(givenId)
      .then((p) => {
        if (!live || !p) return;
        setPerson(p);
        setCantReceive(!p.ready);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [givenId]);

  // On a keyboard, a number starts the amount without choosing Other first.
  const canType = view.at === "amount" && typed === null && !sending;
  useEffect(() => {
    if (!canType) return;
    const onKey = (e: KeyboardEvent) => {
      if (!/^[0-9]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, [contenteditable]")) return;
      e.preventDefault();
      setTyped(e.key);
      setCents(Number(e.key) * 100);
      setError(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canType]);

  if (!profile) return null;
  const me: TipFor = { id: profile.id, name: profile.displayName, avatar: profile.avatarUrl };
  const first = person?.name.split(" ")[0] ?? "";
  const handle = person?.username ? `@${person.username}` : (person?.name ?? "");
  const balance = hasLoaded ? Math.floor(usdcBalance * 100 + 1e-6) : null;
  const problem = cantReceive ? `${first} can't receive tips yet.` : tipAmountProblem(cents, null);
  const short = !problem && balance !== null && cents > balance;
  const walletReady = !!signingWallet?.signTypedData && !!address;

  function typeAmount() {
    setTyped("");
    setCents(0);
    setError(null);
  }
  function go(next: View, message: string | null = null) {
    setError(message);
    setAttempt((n) => n + 1);
    setView(next);
  }
  function follow(step: PinStep) {
    if (step.step === "create") go({ at: "setup", change: false, returning: false });
    else if (step.step === "enter") go({ at: "enter" }, step.left === undefined ? null : pinStepMessage(step));
    else go({ at: step.step, until: step.until });
  }

  async function send(pin?: string) {
    if (!person || !signingWallet?.signTypedData || !address || sending) return;
    setSending(true);
    setError(null);
    setNotice(null);
    try {
      const prep = await prepareTipAction(person.id, cents, pin);
      if (!alive.current) return;
      if (!prep.ok) {
        if (prep.pin) return follow(prep.pin);
        throw new SendError(prep.error);
      }
      const sigs = await signTipDraft(prep.draft, { paidCents: cents, signer: address }, signingWallet.signTypedData);
      const res = await submitTipAction({ toId: person.id, note, roomId: request.roomId }, prep.draft, sigs);
      refresh();
      notifyWalletTransactionsChanged();
      if (!alive.current) return;
      if (res.ok) {
        haptic("success");
        return go({ at: "sent" });
      }
      if (res.pin) return follow(res.pin);
      if (!res.pending) throw new SendError(res.error);
      go({ at: "amount" });
      setNotice(res.error);
    } catch (e) {
      if (!alive.current) return;
      if (isOutdatedPage(e)) setOutdated(true);
      go({ at: "amount" }, isOutdatedPage(e) ? "Rivaly was just updated. Nothing was sent." : readable(e));
    } finally {
      if (alive.current) setSending(false);
    }
  }

  const big = tipMoney(cents);
  const amountScreen = person && (
    <div className="flex min-h-[min(600px,72dvh)] flex-col items-center text-center">
      {/* Short screens keep the slide in view: a smaller face, tighter gaps. */}
      <span className="[@media(max-height:700px)]:-my-6 [@media(max-height:700px)]:scale-50">
        <Face name={person.name} avatar={person.avatar} size={104} />
      </span>
      <p className="mt-3 max-w-full truncate font-display text-title-1 text-foreground"><HolderName of={person.id}>{person.name}</HolderName></p>
      <p className="h-6 text-body text-secondary">{person.username && `@${person.username}`}</p>

      {typed === null ? (
        <button
          type="button"
          disabled={sending}
          onClick={typeAmount}
          aria-label={`${big}. Type another amount`}
          className="my-6 cursor-text font-display [@media(max-height:700px)]:my-3 font-extrabold leading-none tracking-tighter tabular-nums text-foreground"
          style={{ fontSize: amountSize(big) }}
        >
          {big}
        </button>
      ) : (
        <label className="my-6 flex [@media(max-height:700px)]:my-3 items-center font-display font-extrabold leading-none tracking-tighter tabular-nums text-foreground" style={{ fontSize: amountSize(`$${typed}`) }}>
          <span className={typed ? "" : "text-tertiary"}>$</span>
          <input
            ref={amountInput}
            autoFocus
            onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
            inputMode="decimal"
            aria-label="Amount in dollars"
            value={typed}
            placeholder="0"
            onChange={(e) => {
              const v = e.target.value.replace(",", ".");
              if (!/^\d{0,3}(\.\d{0,2})?$/.test(v)) return;
              setTyped(v);
              setCents(Math.round((parseFloat(v) || 0) * 100));
              setError(null);
            }}
            className="bg-transparent outline-none placeholder:text-tertiary"
            style={{ width: `calc(${Math.max(1, typed.replace(".", "").length)} * (1ch - 0.05em) + ${typed.includes(".") ? 0.3 : 0.06}em)`, font: "inherit", letterSpacing: "inherit" }}
          />
        </label>
      )}

      <div className="flex gap-2" role="group" aria-label="Amount">
        {PRESETS.map((c) => (
          <Chip
            key={c}
            selected={typed === null && cents === c}
            onClick={() => {
              setTyped(null);
              setCents(c);
              setError(null);
            }}
          >
            {tipMoney(c)}
          </Chip>
        ))}
        <Chip
          selected={typed !== null}
          onClick={() => {
            if (typed !== null) return amountInput.current?.focus();
            typeAmount();
          }}
        >
          Other
        </Chip>
      </div>

      {note === null ? (
        <button type="button" onClick={() => setNote("")} className="press mt-3 h-11 px-4 text-body text-secondary hover:text-foreground">
          Add a note
        </button>
      ) : (
        <input
          autoFocus={!request.resume}
          value={note}
          onChange={(e) => setNote(e.target.value.slice(0, TIP_NOTE_MAX))}
          onBlur={() => !note.trim() && setNote(null)}
          aria-label="Note"
          placeholder="You called it"
          className="mt-3 h-11 w-full bg-transparent text-center text-body-lg text-foreground outline-none placeholder:text-tertiary"
        />
      )}

      <div className="mt-auto w-full pt-4">
        <p role={error || problem ? "alert" : undefined} className={`mb-3 min-h-5 text-label ${error || short || cantReceive ? "text-no-ink" : "text-secondary"}`}>
          {error ?? notice ?? (typed === "" ? `Up to ${tipMoney(TIP_MAX_CENTS)}` : (problem ?? (short ? `You have ${tipMoney(balance ?? 0)}. This needs ${tipMoney(cents)}.` : `Fee ${tipMoney(tipFeeCents(cents))}. ${first} receives ${tipMoney(tipArrivesCents(cents))}.`)))}
        </p>
        {outdated ? (
          <Button variant="inverse" size="cta" onClick={() => window.location.reload()}>
            Refresh
          </Button>
        ) : short ? (
          <Button
            variant="inverse"
            size="cta"
            onClick={() => {
              closeTip();
              openQuickDeposit();
            }}
          >
            Deposit
          </Button>
        ) : status === "loading" ? (
          <Button size="cta" pending>
            Getting your wallet ready
          </Button>
        ) : !walletReady ? (
          <Button variant="inverse" size="cta" onClick={() => void reconnect(pathname)}>
            Sign in to send
          </Button>
        ) : problem ? (
          <Button size="cta" disabled>
            Slide to pass
          </Button>
        ) : (
          <PassTrack key={attempt} label={sending ? "Passing…" : `Slide to pass ${big}`} me={me} them={person} busy={sending} onPass={() => void send()} />
        )}
      </div>
    </div>
  );

  return (
    <BottomSheet
      open={request.open}
      onClose={() => {
        clearTipResume();
        closeTip();
      }}
      title={view.at === "sent" ? "Sent" : "Tip"}
      onBack={view.at === "amount" && !request.person && !sending ? () => go({ at: "find" }) : undefined}
    >
      {view.at === "find" ? (
        <FindPerson
          onPick={(p) => {
            setPerson(p);
            setCantReceive(false);
            go({ at: "amount" });
          }}
        />
      ) : view.at === "sent" && person ? (
        <div className="flex min-h-[min(600px,72dvh)] flex-col items-center text-center" role="status">
          <div className="mt-auto flex">
            <Face name={me.name} avatar={me.avatar} size={120} inset className="bg-surface-elevated ring-4 ring-surface" />
            <Face name={person.name} avatar={person.avatar} size={120} inset className="tip-lands -ml-6 bg-surface-elevated ring-4 ring-surface" />
          </div>
          <p className="mt-8 font-display font-extrabold leading-none tracking-tighter tabular-nums text-foreground" style={{ fontSize: amountSize(tipMoney(tipArrivesCents(cents))) }}>
            {tipMoney(tipArrivesCents(cents))}
          </p>
          <p className="mt-3 max-w-full truncate font-display text-title-1 text-foreground">{first} has it</p>
          {person.username && <p className="mt-1 text-body text-secondary">Sent to @{person.username}</p>}
          <div className="mt-auto w-full pt-8">
            <Button variant="inverse" size="cta" onClick={closeTip}>
              Done
            </Button>
          </div>
        </div>
      ) : view.at === "enter" ? (
        <EnterPinStep amount={big} to={handle} busy={sending} error={error} attempt={attempt} onPin={(pin) => void send(pin)} onBack={() => go({ at: "amount" })} onForgot={() => go({ at: "setup", change: true, returning: false })} />
      ) : view.at === "setup" ? (
        <PinSetup
          key={String(view.change)}
          change={view.change}
          returning={view.returning}
          onLeave={() => person && saveTipResume({ person, cents, note: note ?? "", roomId: request.roomId, change: view.change })}
          onStay={clearTipResume}
          onHasPin={() => go({ at: "enter" })}
          onSaved={(pin, until) => (until ? go({ at: "waiting", until, changed: true }) : walletReady ? void send(pin) : go({ at: "amount" }))}
        />
      ) : view.at === "locked" ? (
        <LockedStep until={view.until} onForgot={() => go({ at: "setup", change: true, returning: false })} onClose={closeTip} />
      ) : view.at === "waiting" ? (
        <WaitingStep until={view.until} justChanged={view.changed === true} onClose={closeTip} />
      ) : (
        amountScreen
      )}
    </BottomSheet>
  );
}
