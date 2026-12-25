"use client";

import { useEffect, useRef, useState } from "react";
import { unstable_isUnrecognizedActionError as isOutdatedPage } from "next/navigation";
import { BottomSheet } from "@/components/bottom-sheet";
import { formatUsdc } from "@/lib/wallet/format";
import { useWallet } from "@/lib/wallet/wallet-context";
import { dynamic, useDynamicState } from "@/lib/wallet/dynamic-bridge";
import { SendError, signSendDraft } from "@/lib/chain/sends";
import { elysiumTxUrl } from "@/lib/chain/config";
import { prepareRelayWithdraw, submitRelayWithdraw } from "@/app/wallet/relay-withdraw-actions";
import { prepareElysiumWithdraw, saveWithdrawPin, submitElysiumWithdraw, withdrawPinStatus } from "@/app/wallet/elysium-withdraw-actions";
import { Button, SlideToConfirm } from "@/components/ui";
import { destinationError } from "@/lib/relay/destination";
import { relayNetwork, type RelayNetwork } from "@/lib/relay/networks";
import { notifyWalletTransactionsChanged } from "@/lib/wallet/use-wallet-transactions";
import { useRelayWithdrawals, useWithdrawPrice } from "./use-relay-withdrawals";
import { NetworkPicker, PROGRESS_TITLE, WithdrawForm, WithdrawProgress, WithdrawReview } from "./withdraw-networks";
import { pinStepMessage, type PinStep } from "@/lib/withdraw-pin/types";
import { clearWithdrawResume, readWithdrawResume, saveWithdrawResume } from "@/lib/withdraw-pin/resume";
import { ChoosePinStep, EnterPinStep, IdentityStep, LockedStep, WaitingStep } from "./withdraw-pin-steps";

// Loose client-side sanity check — not a substitute for real validation,
// just a friendlier failure than waiting on the chain to reject it. The
// server and the contract are the real gate.
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

const OUTDATED = "Rivaly was just updated. Nothing was sent. Refresh the page and try again.";

// Raw wallet and network errors are unreadable, and money moving is the worst
// place to show one. Our own messages (SendError) pass through; the rest are
// translated, and the original goes to the console.
function readableError(error: unknown): string {
  if (error instanceof SendError) return error.message;
  const lower = (error instanceof Error ? error.message : String(error)).toLowerCase();
  if (lower.includes("insufficient")) {
    return "Not enough balance for this transfer.";
  }
  if (lower.includes("reject") || lower.includes("denied") || lower.includes("cancel")) {
    return "Transfer cancelled.";
  }
  console.error("[withdraw] failed", error);
  return "Something went wrong. Check your balance before you try again.";
}

/** Which screen is up. "details" (address and amount) is the only one while the PIN is off. */
type View = "details" | "network" | "review" | "enter" | "choose" | "again" | "identity" | "locked" | "waiting";

// Google's answer comes back with a page load (phones), a moment after the sheet reopens.
const RETURN_WAIT_MS = 20_000;

// Withdrawals are gasless: the user's Elysium wallet signs the send, Rivaly's
// relayer submits it and pays the fee (elysium-withdraw-actions.ts). Signing
// only ever happens with the wallet whose balance is shown — never just
// whichever wallet Dynamic marked primary.
//
// With the withdrawal PIN on (lib/withdraw-pin), the server says what's needed
// and the sheet shows it:
//   first time   details → choose PIN → again → confirm it's you → sent
//   after that   details → PIN → sent
//   forgot       confirm it's you → new PIN → again → wait 24 hours
// Google sign-ins confirm it's them before choosing the PIN, because on phones
// that leaves the page and a typed PIN is never stored to survive the trip.
//
// With withdrawals to other networks on, they pick one first and the same send
// goes to a one-time Relay address instead (lib/relay/withdraw.ts), after one
// last look at it: details → review → PIN → on its way. Off, this sheet is
// Elysium only, as it always was.
export function WithdrawSheet({
  open,
  onClose,
  onSuccess,
}: {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { usdcBalance, hasLoaded, balanceAddress, realMoney, withdrawNetworks, refresh } = useWallet();
  const dynamicState = useDynamicState();
  const { identity } = dynamicState;
  const evmWallet = dynamicState.wallets.find((w) => w.isEvm && w.address.toLowerCase() === balanceAddress?.toLowerCase()) ?? null;
  const [toAddress, setToAddress] = useState("");
  const [amount, setAmount] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The site was updated after this page loaded, so only a refresh can fix it.
  const [outdated, setOutdated] = useState(false);
  const [signature, setSignature] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [view, setView] = useState<View>("details");
  // What the server last said the PIN needs; null while it's off (or not known yet).
  const [pinStep, setPinStep] = useState<PinStep | null>(null);
  const [change, setChange] = useState(false);
  const [until, setUntil] = useState("");
  const [busy, setBusy] = useState(false);
  const [codeSent, setCodeSent] = useState(false);
  // Counts tries, so each one starts with empty boxes.
  const [attempt, setAttempt] = useState(0);
  // Kept only while the sheet is open, never on screen or in storage.
  const chosenPin = useRef<string | null>(null);
  const proof = useRef<string | null>(null);
  // Bumped when the sheet closes, so an answer that arrives later is ignored.
  const session = useRef(0);

  const [picked, setPicked] = useState<RelayNetwork | null>(null);
  const network = withdrawNetworks ? picked : null;
  const away = useRelayWithdrawals({ open: open && realMoney === true, onSettled: refresh });

  const amountNum = parseFloat(amount);
  const walletReady = !!evmWallet?.signTypedData && !!balanceAddress;
  const affordable = hasLoaded && amountNum > 0 && amountNum <= usdcBalance;
  const amountCents = affordable ? Math.round(amountNum * 100) : 0;
  const price = useWithdrawPrice(network?.id ?? null, amountCents, open && amountCents >= (network?.min ?? 0) * 100);
  const goodAddress = network ? toAddress !== "" && !!balanceAddress && destinationError(network, toAddress, balanceAddress) === null : EVM_ADDRESS_RE.test(toAddress);
  const readyToSend = walletReady && goodAddress && affordable && (!network || price?.ok === true);
  const canSubmit = readyToSend && !sending;

  function handleClose() {
    setToAddress("");
    setAmount("");
    setSending(false);
    setError(null);
    setSignature(null);
    setNotice(null);
    session.current++;
    chosenPin.current = null;
    proof.current = null;
    clearWithdrawResume();
    setView("details");
    setPinStep(null);
    setChange(false);
    setBusy(false);
    setCodeSent(false);
    setPicked(null);
    // Put away once the sheet has slid shut, so it doesn't change on the way down.
    if (away.current && away.current.state !== "moving" && away.current.state !== "late") window.setTimeout(away.dismiss, 400);
    onClose();
  }

  function show(next: View, message: string | null = null) {
    setError(message);
    setAttempt((n) => n + 1);
    setView(next);
  }

  function askForRefresh() {
    setOutdated(true);
    show("details", OUTDATED);
  }

  /** Goes where the server says: make a PIN, type it, or wait. */
  function follow(step: PinStep) {
    setPinStep(step);
    if (step.step === "create") startPin(false);
    else if (step.step === "enter") show("enter", step.left === undefined ? null : pinStepMessage(step));
    else {
      setUntil(step.until);
      show(step.step);
    }
  }

  function startPin(changing: boolean) {
    chosenPin.current = null;
    proof.current = null;
    setChange(changing);
    setCodeSent(false);
    show(changing || identity?.kind === "google" ? "identity" : "choose");
  }

  // Open on the right screen: a lock or a wait shows before anything is typed.
  // Only a hint. If it's slow or fails, sending asks the server anyway.
  useEffect(() => {
    if (!open) return;
    const mine = session.current;
    const current = () => mine === session.current;
    const back = readWithdrawResume();
    void (async () => {
      const step = await withdrawPinStatus().catch(() => null);
      if (!current() || !step) return;
      setPinStep(step);
      if (back && (step.step === "create" || back.change)) {
        // Back from confirming with Google: pick up where they left.
        setToAddress(back.to);
        setAmount(back.amount);
        setPicked(relayNetwork(back.network));
        setChange(back.change);
        setView("identity");
        setBusy(true);
        const deadline = Date.now() + RETURN_WAIT_MS;
        let held: string | null = null;
        while (current() && !(held = dynamic.heldIdentityProof()) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 400));
        if (!current()) return;
        clearWithdrawResume();
        setBusy(false);
        if (!held) return setError("Google didn't confirm it. Try again.");
        proof.current = held;
        setAttempt((n) => n + 1);
        setView("choose");
      } else if (step.step === "locked" || step.step === "waiting") {
        setUntil(step.until);
        setView(step.step);
      }
    })();
  }, [open]);

  async function startIdentity() {
    if (!identity || busy) return;
    const mine = session.current;
    setBusy(true);
    setError(null);
    try {
      if (identity.kind === "email") {
        const sent = await dynamic.sendIdentityCode();
        if (mine !== session.current) return;
        if (sent) {
          setCodeSent(true);
          setAttempt((n) => n + 1);
        } else setError("Couldn't send the code. Try again in a moment.");
        return;
      }
      if (identity.kind === "google") saveWithdrawResume({ to: toAddress, amount, network: network?.id ?? null, change });
      const got = await dynamic.askWalletOrGoogle();
      if (mine !== session.current) return;
      clearWithdrawResume();
      if (got) await identified(got);
      else setError(identity.kind === "google" ? "Google didn't confirm it. Try again." : "Your wallet didn't approve it. Try again.");
    } catch {
      if (mine === session.current) setError("Couldn't confirm it's you. Try again.");
    } finally {
      if (mine === session.current) setBusy(false);
    }
  }

  async function enterIdentityCode(code: string) {
    const mine = session.current;
    setBusy(true);
    setError(null);
    const got = await dynamic.checkIdentityCode(code).catch(() => null);
    if (mine !== session.current) return;
    if (got) await identified(got);
    else show("identity", "That code didn't work. Check it, or send a new one.");
    if (mine === session.current) setBusy(false);
  }

  /** It's them: save the PIN if it's chosen already, otherwise choose it now. */
  async function identified(token: string) {
    proof.current = token;
    if (chosenPin.current) await savePin();
    else show("choose");
  }

  async function typedAgain(pin: string) {
    if (pin !== chosenPin.current) {
      chosenPin.current = null;
      return show("choose", "Those didn't match. Choose your PIN again.");
    }
    if (proof.current) await savePin();
    else show("identity");
  }

  async function savePin() {
    const pin = chosenPin.current;
    const token = proof.current;
    if (!pin || !token) return;
    const mine = session.current;
    setBusy(true);
    const res = await saveWithdrawPin(pin, token, change).catch((e) => (isOutdatedPage(e) ? "outdated" : null));
    if (mine !== session.current) return;
    if (res === "outdated") {
      setBusy(false);
      return askForRefresh();
    }
    setBusy(false);
    if (res?.ok) {
      chosenPin.current = null;
      proof.current = null;
      if (res.waitUntil) {
        setUntil(res.waitUntil);
        return show("waiting");
      }
      setPinStep({ step: "enter" });
      setChange(false);
      // The withdrawal they came for carries on with the PIN they just made.
      if (readyToSend) return submit(pin);
      return show("details");
    }
    if (res?.hasPin) return follow({ step: "enter" });
    if (res?.checkAgain) {
      proof.current = null;
      setCodeSent(false);
      return show("identity", res.error);
    }
    chosenPin.current = null;
    show("choose", res?.error ?? "Couldn't save your PIN. Try again.");
  }

  async function submitElysium(pin?: string) {
    if (!evmWallet?.signTypedData || !balanceAddress) return;
    const mine = session.current;
    const amountCents = Math.round(amountNum * 100);
    const prep = await prepareElysiumWithdraw(toAddress, amountCents, pin);
    if (!prep.ok && prep.pin) return mine === session.current ? follow(prep.pin) : undefined;
    if (!prep.ok) throw new SendError(prep.error);
    // The wallet signs only if the prepared send matches what was typed here.
    const sigs = await signSendDraft(prep.draft, { to: toAddress, amountCents, signer: balanceAddress }, evmWallet.signTypedData);
    const res = await submitElysiumWithdraw(prep.draft, sigs);
    if (!res.ok) {
      if (res.pin) return mine === session.current ? follow(res.pin) : undefined;
      if (res.pending) {
        setView("details");
        setNotice(res.error);
        onSuccess();
        return;
      }
      throw new SendError(res.error);
    }
    setSignature(res.txHash);
    onSuccess();
  }

  // The same send, to the address Relay made for it. The server checked that
  // this address pays the person's own, on the network they picked.
  async function submitAway(to: RelayNetwork, shownMicros: number, pin?: string) {
    if (!evmWallet?.signTypedData || !balanceAddress) return;
    const mine = session.current;
    const prep = await prepareRelayWithdraw({ network: to.id, to: toAddress, amountCents, shownMicros, pin });
    if (!prep.ok && prep.pin) return mine === session.current ? follow(prep.pin) : undefined;
    if (!prep.ok) throw new SendError(prep.error);
    const sigs = await signSendDraft(prep.draft, { to: prep.payTo, amountCents, signer: balanceAddress }, evmWallet.signTypedData);
    const res = await submitRelayWithdraw(prep.draft, sigs);
    if (!res.ok) {
      if (res.pin) return mine === session.current ? follow(res.pin) : undefined;
      throw new SendError(res.error);
    }
    if (mine === session.current) {
      setView("details");
      setToAddress("");
      setAmount("");
      away.start(res.withdrawal);
    }
    refresh();
    notifyWalletTransactionsChanged();
  }

  function pickNetwork(next: RelayNetwork | null) {
    // A Solana address means nothing anywhere else, and the other way round.
    if ((next?.route ?? "evm") !== (network?.route ?? "evm")) setToAddress("");
    setPicked(next);
    show("details");
  }

  async function submit(pin?: string) {
    if (!canSubmit) return;
    setSending(true);
    setError(null);
    setNotice(null);
    try {
      if (!network) await submitElysium(pin);
      else if (price?.ok) await submitAway(network, price.arriveMicros, pin);
    } catch (e) {
      if (isOutdatedPage(e)) return askForRefresh();
      setView("details");
      setError(readableError(e));
    } finally {
      setSending(false);
    }
  }

  const action = outdated ? (
    <Button variant="inverse" size="cta" onClick={() => window.location.reload()}>
      Refresh
    </Button>
  ) : canSubmit && pinStep && view !== "review" ? (
    <Button variant="inverse" size="cta" onClick={() => follow(pinStep)}>
      Continue
    </Button>
  ) : canSubmit ? (
    // Money leaves on a deliberate slide, not a stray tap.
    <SlideToConfirm
      label={`Withdraw $${amountNum.toFixed(2)}`}
      onConfirm={() => (pinStep ? follow(pinStep) : void submit())}
      track="var(--foreground)"
      knob="var(--background)"
      ink="var(--background)"
    />
  ) : (
    <button
      disabled
      className="h-14 rounded-control bg-foreground px-4 text-body-lg font-semibold text-background disabled:opacity-40"
    >
      {sending ? "Sending…" : "Confirm withdrawal"}
    </button>
  );
  // With a network to pick, the sending happens on the review screen.
  const next = outdated ? (
    action
  ) : (
    <Button variant="inverse" size="cta" disabled={!canSubmit} onClick={() => show("review")}>
      {sending ? "Sending…" : "Review"}
    </Button>
  );
  const progress = view === "details" && !signature ? away.current : null;

  return (
    <BottomSheet open={open} onClose={handleClose} title={progress ? PROGRESS_TITLE[progress.state] : view === "network" ? "Send to" : view === "review" && !signature ? "Review" : "Withdraw"}
      onBack={!signature && (view === "network" || (view === "review" && !sending)) ? () => show("details") : undefined}
    >
      {signature ? (
        <div className="flex flex-col items-center gap-3 text-center">
          <p className="text-body text-foreground">Sent {formatUsdc(amountNum)} USDC.</p>
          {elysiumTxUrl(signature) && (
            <a
              href={elysiumTxUrl(signature)!}
              target="_blank"
              rel="noopener noreferrer"
              className="text-body text-secondary underline hover:text-foreground"
            >
              View on Elysium Explorer
            </a>
          )}
          <button
            onClick={handleClose}
            className="mt-2 rounded-control bg-foreground px-4 py-3 text-body font-medium text-background active:scale-[0.97]"
            style={{ transition: "transform 150ms ease-out" }}
          >
            Done
          </button>
        </div>
      ) : view === "enter" ? (
        <EnterPinStep amount={formatUsdc(amountNum)} to={toAddress} on={network?.name} busy={sending} error={error} attempt={attempt} onPin={(pin) => void submit(pin)} onBack={() => show(withdrawNetworks ? "review" : "details")} onForgot={() => startPin(true)} />
      ) : view === "choose" || view === "again" ? (
        <ChoosePinStep
          again={view === "again"}
          change={change}
          busy={busy || sending}
          error={error}
          attempt={attempt}
          onPin={(pin) => {
            if (view === "again") return void typedAgain(pin);
            chosenPin.current = pin;
            show("again");
          }}
        />
      ) : view === "identity" ? (
        <IdentityStep check={identity} ready={dynamicState.load === "ready"} change={change} codeSent={codeSent} busy={busy || sending} error={error} attempt={attempt} onStart={() => void startIdentity()} onCode={(code) => void enterIdentityCode(code)} />
      ) : view === "locked" ? (
        <LockedStep until={until} onForgot={() => startPin(true)} onClose={handleClose} />
      ) : view === "waiting" ? (
        <WaitingStep until={until} justChanged={change} onClose={handleClose} />
      ) : view === "network" ? (
        <NetworkPicker value={network} onPick={pickNetwork} />
      ) : view === "review" ? (
        <WithdrawReview network={network} to={toAddress} amount={amountNum} price={price} message={price && !price.ok ? price.error : null}>
          {action}
        </WithdrawReview>
      ) : progress ? (
        <WithdrawProgress withdrawal={progress} onClose={handleClose} onAgain={away.dismiss} />
      ) : withdrawNetworks ? (
        <WithdrawForm
          network={network}
          wallet={balanceAddress ?? ""}
          to={toAddress}
          onTo={(v) => {
            setError(null);
            setToAddress(v);
          }}
          amount={amount}
          onAmount={(v) => {
            setError(null);
            setAmount(v);
          }}
          balance={hasLoaded ? usdcBalance : null}
          price={price}
          message={error ? { text: error, bad: true } : notice ? { text: notice, bad: false } : !walletReady ? { text: "Getting your wallet ready…", bad: false } : null}
          onPick={() => show("network")}
        >
          {next}
        </WithdrawForm>
      ) : (
        <div className="flex flex-col gap-3">
          <input
            value={toAddress}
            onChange={(e) => setToAddress(e.target.value.trim())}
            placeholder="Destination Elysium address (0x…)"
            className="w-full rounded-control border border-line bg-surface px-4 py-3 tabular-nums text-body text-foreground placeholder:text-secondary focus:border-line-strong focus:outline-none"
            style={{ transition: "border-color 150ms ease" }}
          />
          <div>
            <input
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              type="number"
              min="0"
              step="0.01"
              placeholder="Amount in USDC"
              className="w-full rounded-control border border-line bg-surface px-4 py-3 tabular-nums text-body-lg text-foreground placeholder:text-secondary focus:border-line-strong focus:outline-none"
              style={{ transition: "border-color 150ms ease" }}
            />
            <p className="mt-1 text-caption text-secondary">
              Available: {hasLoaded ? `${formatUsdc(usdcBalance)} USDC` : "checking…"}
            </p>
          </div>

          <p className="text-caption text-secondary">No network fee — Rivaly covers it. The address has to accept USDC on Elysium: money sent to one that doesn&apos;t can be lost.</p>
          {!walletReady && (
            <p className="text-caption text-secondary">Getting your wallet ready… this can take a few seconds.</p>
          )}
          {error && <p className="text-caption text-no-ink">{error}</p>}
          {notice && <p className="text-caption text-secondary">{notice}</p>}

          {action}
        </div>
      )}
    </BottomSheet>
  );
}
