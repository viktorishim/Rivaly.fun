// Server-only. Withdrawals to other networks.
//
// Relay makes an address for one payment. Once its answer is checked (check.ts),
// Rivaly's ordinary withdrawal sends the money there, signed by the person's
// own wallet and approved by their PIN like any other (chain/send-flow.ts).
// Relay pays them on the network they picked, or sends it back to their Rivaly
// wallet. The money never passes through Rivaly.
//
//   start    checks where it's going, gets the one-time address, prepares the send
//   send     submits the signed send, once
//   follow   says how it's getting on

import type { SupabaseClient } from "@supabase/supabase-js";
import type { PrepareSendResult, SendResult } from "../chain/send-flow.ts";
import { sendDraftFromJson, withdrawKey, type SendDraft, type SendSignatures } from "../chain/sends.ts";
import type { PinStep } from "../withdraw-pin/types.ts";
import { covered, RelayError, type RelayApi } from "./api.ts";
import { readWithdrawal, readWithdrawPrice, readWithdrawQuote, RelayMismatch, withdrawPriceBody, withdrawQuoteBody, type WithdrawPrice } from "./check.ts";
import { destinationError } from "./destination.ts";
import { FREE_UP_TO, isFree, relayNetwork, type RelayWithdrawal, type RelayWithdrawalState } from "./networks.ts";

type Db = Pick<SupabaseClient, "from">;

export interface Withdrawer {
  userId: string;
  wallet: `0x${string}`;
}

export const WITHDRAW_OFF = "Withdrawals to other networks are off right now. You can still withdraw on Elysium.";
const TRY_AGAIN = "Couldn't get that ready. Nothing was sent. Try again in a moment.";
/** How much less than the screen showed may arrive before it has to be shown again. */
const PRICE_SHIFT = { share: 0.01, micros: 50_000 };
/** A signed send can't be used after ten minutes, so one that was never queued by then never will be. */
/** Rivaly pays the fee on this many a day for each person. After that they see it and pay it. */
const FREE_PER_DAY = 5;
const DAY_MS = 24 * 60 * 60_000;
const NEVER_SENT_MS = 15 * 60_000;
const FINISHED = ["arrived", "refunded", "stopped"];
const SHOW_FINISHED_MS = 24 * 60 * 60_000;

function messageFor(e: unknown): string {
  if (e instanceof RelayError) {
    if (["CHAIN_DISABLED", "ROUTE_TEMPORARILY_RESTRICTED", "INSUFFICIENT_LIQUIDITY"].includes(e.code)) return "This network isn't working right now. Try another.";
    if (e.code === "AMOUNT_TOO_LOW") return "That's too little to send to this network.";
    if (/^(BLOCKED|SANCTIONED)_WALLET/.test(e.code)) return "Relay can't deliver to that address.";
  }
  if (e instanceof RelayMismatch && e.message === "fee too high") return "The fee is too high right now. Try another network.";
  return TRY_AGAIN;
}

function checkAmount(networkId: unknown, amountCents: unknown) {
  const network = relayNetwork(networkId);
  if (!network) return { error: "Pick a network." };
  if (!Number.isSafeInteger(amountCents) || (amountCents as number) < 1) return { error: "Enter an amount." };
  if ((amountCents as number) < network.min * 100) return { error: `Send at least $${network.min} to ${network.name}.` };
  return { network, amountCents: amountCents as number };
}

export type WithdrawPriceResult = ({ ok: true } & WithdrawPrice) | { ok: false; error: string };

/** Whether Rivaly still pays for this person's withdrawals today. Unreadable counts as no. */
export async function freeLeft(db: Db, userId: string, now = Date.now()): Promise<boolean> {
  const { data, error } = await db.from("relay_withdrawals").select("sent_at, state").match({ user_id: userId }).neq("state", "ready").order("sent_at", { ascending: false }).limit(FREE_PER_DAY * 2);
  if (error || !data) return false;
  return (data as { sent_at: string | null; state: string }[]).filter((w) => w.state !== "stopped" && now - (Date.parse(w.sent_at ?? "") || now) < DAY_MS).length < FREE_PER_DAY;
}

/** `free` says this person's fee may be covered; the amount decides the rest. */
export async function withdrawPrice(api: Pick<RelayApi, "price">, networkId: unknown, amountCents: unknown, free = false): Promise<WithdrawPriceResult> {
  const a = checkAmount(networkId, amountCents);
  if ("error" in a) return { ok: false, error: a.error! };
  try {
    const price = await covered(free && a.amountCents <= FREE_UP_TO * 100, async (f) => readWithdrawPrice(await api.price(withdrawPriceBody(a.network, a.amountCents, f)), a.network, a.amountCents, f));
    return { ok: true, ...price };
  } catch (e) {
    console.error("[relay] withdrawal price refused", a.network.id, e instanceof Error ? e.message : "unknown error");
    return { ok: false, error: e instanceof RelayError || (e instanceof RelayMismatch && e.message === "fee too high") ? messageFor(e) : "Couldn't get the price. Try again." };
  }
}

export interface StartInput {
  network: unknown;
  to: unknown;
  amountCents: unknown;
  /** What the screen said would arrive. */
  shownMicros: unknown;
  pin?: string;
}
export type StartResult = { ok: true; draft: unknown; payTo: string } | { ok: false; error: string; pin?: PinStep };

export async function startWithdrawal(
  db: Db,
  api: Pick<RelayApi, "quote">,
  me: Withdrawer,
  input: StartInput,
  prepare: (to: string, amountCents: number, pin?: string) => Promise<PrepareSendResult>,
  free = false,
): Promise<StartResult> {
  const a = checkAmount(input.network, input.amountCents);
  if ("error" in a) return { ok: false, error: a.error! };
  const { network, amountCents } = a;
  const recipient = typeof input.to === "string" ? input.to.trim() : "";
  const problem = destinationError(network, recipient, me.wallet);
  if (problem) return { ok: false, error: problem };

  let quote: ReturnType<typeof readWithdrawQuote>;
  try {
    quote = await covered(free && amountCents <= FREE_UP_TO * 100, async (f) => {
      const q = { network, recipient, wallet: me.wallet, amountCents, free: f };
      return readWithdrawQuote(await api.quote(withdrawQuoteBody(q)), q);
    });
  } catch (e) {
    console.error("[relay] withdrawal refused", network.id, e instanceof Error ? e.message : "unknown error");
    return { ok: false, error: messageFor(e) };
  }
  const shown = Number(input.shownMicros);
  const sending = amountCents * 10_000;
  // Shown as free means free: not even a few cents may come back in.
  const noLongerFree = isFree(sending, shown) && !isFree(sending, quote.arriveMicros);
  if (!(shown > 0) || noLongerFree || quote.arriveMicros < shown * (1 - PRICE_SHIFT.share) - PRICE_SHIFT.micros) {
    return { ok: false, error: "The price just changed. Nothing was sent. Check it and try again." };
  }

  // The ordinary withdrawal from here: balance, contracts, PIN.
  const prep = await prepare(quote.payTo, amountCents, input.pin);
  if (!prep.ok) return prep;

  // Written down before anything can be signed, so it can always be followed.
  const { error } = await db.from("relay_withdrawals").insert({
    user_id: me.userId,
    wallet: me.wallet,
    network: network.id,
    recipient,
    pay_to: quote.payTo,
    amount_micros: amountCents * 10_000,
    arrive_micros: quote.arriveMicros,
  });
  if (error) {
    console.error("[relay] withdrawal not saved", error.message);
    return { ok: false, error: TRY_AGAIN };
  }
  return { ok: true, draft: prep.draft, payTo: quote.payTo };
}

interface Row {
  id: string;
  network: string;
  recipient: string;
  pay_to: string;
  amount_micros: number;
  arrive_micros: number;
  state: string;
  send_key: string | null;
  reference: string | null;
  sent_at: string | null;
}
const COLUMNS = "id, network, recipient, pay_to, amount_micros, arrive_micros, state, send_key, reference, sent_at";

const shape = (r: Row, state: RelayWithdrawalState): RelayWithdrawal => ({
  id: r.id,
  state,
  network: relayNetwork(r.network)!.id,
  to: r.recipient,
  amountMicros: Number(r.amount_micros),
  arriveMicros: Number(r.arrive_micros),
  reference: r.reference,
  startedAt: r.sent_at ?? new Date().toISOString(),
});

export type SendWithdrawalResult = { ok: true; withdrawal: RelayWithdrawal } | { ok: false; error: string; pin?: PinStep };

export async function sendWithdrawal(
  db: Db,
  me: Withdrawer,
  draftJson: unknown,
  sigs: SendSignatures,
  submit: (draftJson: unknown, sigs: SendSignatures) => Promise<SendResult>,
  now = Date.now(),
): Promise<SendWithdrawalResult> {
  let draft: SendDraft;
  let key: string;
  try {
    draft = sendDraftFromJson(draftJson);
    key = withdrawKey(me.wallet, draft.transfer.nonce);
  } catch {
    return { ok: false, error: TRY_AGAIN };
  }
  // Only a withdrawal this person started, for this exact amount, and only
  // once: the address takes one payment.
  const claim = await db
    .from("relay_withdrawals")
    .update({ state: "sending", send_key: key, sent_at: new Date(now).toISOString() })
    .match({ user_id: me.userId, wallet: me.wallet, pay_to: String(draft.to), amount_micros: Number(draft.transfer.amount), state: "ready" })
    .select(COLUMNS)
    .maybeSingle();
  if (claim.error || !claim.data) return { ok: false, error: "That one can't be sent again. Check your balance, then start over." };
  const row = claim.data as Row;

  let res: SendResult;
  try {
    res = await submit(draftJson, sigs);
  } catch (e) {
    // It broke somewhere. The queue says whether the send got that far; if that
    // can't be read either, it stays "sending" and follow() finds out later.
    console.error("[relay] withdrawal send broke", e instanceof Error ? e.message : "unknown error");
    const { data: job, error } = await db.from("chain_txs").select("status").eq("idempotency_key", key).maybeSingle();
    res = !error && !job ? { ok: false, error: TRY_AGAIN } : { ok: false, pending: true, error: "" };
  }
  if (!res.ok && !res.pending) {
    // Certain that nothing left the wallet.
    await db.from("relay_withdrawals").update({ state: "ready", send_key: null, sent_at: null }).match({ id: row.id });
    return { ok: false, error: res.error, ...(res.pin ? { pin: res.pin } : {}) };
  }
  if (res.ok) await db.from("relay_withdrawals").update({ state: "sent", tx_hash: res.txHash }).match({ id: row.id, state: "sending" });
  return { ok: true, withdrawal: shape(row, "moving") };
}

/**
 * This person's withdrawals to other networks, newest first: any still going
 * or needing help, and what finished in the last day. Works with the switch off.
 */
export async function withdrawalsOf(db: Db, api: Pick<RelayApi, "requests">, me: Withdrawer, now = Date.now()): Promise<RelayWithdrawal[] | null> {
  const { data, error } = await db.from("relay_withdrawals").select(COLUMNS).match({ user_id: me.userId }).neq("state", "ready").order("sent_at", { ascending: false }).limit(5);
  if (error || !data) return null;
  const all = await Promise.all((data as Row[]).filter((r) => relayNetwork(r.network)).map((r) => follow(db, api, r, now)));
  return all.filter((w) => !FINISHED.includes(w.state) || now - Date.parse(w.startedAt) < SHOW_FINISHED_MS);
}

async function follow(db: Db, api: Pick<RelayApi, "requests">, r: Row, now: number): Promise<RelayWithdrawal> {
  if (FINISHED.includes(r.state)) return shape(r, r.state as RelayWithdrawalState);
  const startedAt = Date.parse(r.sent_at ?? "") || now;
  const waiting: RelayWithdrawalState = r.state === "failed" ? "failed" : now - startedAt > 10 * 60_000 ? "late" : "moving";
  try {
    const seen = readWithdrawal(await api.requests(r.pay_to), { payTo: r.pay_to, network: relayNetwork(r.network)!, recipient: r.recipient, startedAt }, now);
    if (seen) {
      const next: Row = { ...r, reference: seen.reference, arrive_micros: seen.arrivedMicros ?? r.arrive_micros };
      if (seen.state === "moving" || seen.state === "late") return shape(next, seen.state);
      await db.from("relay_withdrawals").update({ state: seen.state, reference: seen.reference, arrive_micros: next.arrive_micros }).match({ id: r.id });
      return shape(next, seen.state);
    }
  } catch (e) {
    console.error("[relay] withdrawal status not read", e instanceof Error ? e.message : "unknown error");
    return shape(r, waiting);
  }
  // Relay hasn't seen it. If it was never confirmed as sent, the queue knows why.
  if (r.state === "sending" && r.send_key) {
    const { data: job, error } = await db.from("chain_txs").select("status").eq("idempotency_key", r.send_key).maybeSingle();
    const status = (job as { status: string } | null)?.status;
    if (!error && (status === "reverted" || status === "cancelled" || (!status && now - startedAt > NEVER_SENT_MS))) {
      await db.from("relay_withdrawals").update({ state: "stopped" }).match({ id: r.id, state: "sending" });
      return shape(r, "stopped");
    }
  }
  return shape(r, waiting);
}
