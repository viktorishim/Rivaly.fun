// Reads Relay's answers and refuses anything that isn't exactly what was asked
// for. A deposit address is where someone sends real money, so nothing from
// Relay reaches the screen unless its networks, tokens, amount and recipient
// all match our own values.

import { getAddress, isAddress } from "viem";
import { EXAMPLE_DOLLARS, ROUTE_NETWORK, type RelayDeposit, type RelayDepositState, type RelayNetwork, type RelayQuote, type RelayRoute } from "./networks.ts";

export const ELYSIUM_CHAIN_ID = 99_901;
export const ELYSIUM_USDC = "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65";
/** Relay's name for Elysium inside an order. */
const ELYSIUM_ORDER_NAME = "elysium";
/** Stands in for a person when only a price is asked for. */
const NOBODY = { evm: "0x000000000000000000000000000000000000dEaD", solana: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM" } as const;
/** Relay's documented value for "send refunds back to whoever sent the money". */
export const REFUND_TO_SENDER = { evm: "0x0000000000000000000000000000000000000000", solana: "11111111111111111111111111111111" } as const;

const EXAMPLE_MICROS = EXAMPLE_DOLLARS * 1_000_000;
/** The example amount in a network's own smallest unit. */
const exampleUnits = (n: RelayNetwork): string => `${EXAMPLE_DOLLARS}${"0".repeat(n.decimals)}`;
/** A fee above this share of the amount is refused. */
const MAX_FEE_SHARE = 0.1;
/** Withdrawals can be small, where a fixed fee is a bigger share. The screen shows it before anything is sent. */
const MAX_WITHDRAW_FEE_SHARE = 0.25;
/** How far a withdrawal's price may slip before Relay sends the money back instead: 0.5%, in hundredths of a percent. */
const WITHDRAW_SLIPPAGE = "50";
/**
 * Asks Relay to charge its fee to Rivaly instead of the person. A deposit
 * address takes a cap and nothing finer: above it, the person pays all of the fee.
 */
const RIVALY_PAYS = { subsidizeFees: true, maxSubsidizationAmount: "1250000" } as const;
/** With the fee covered, a little more than was sent can arrive. Anything beyond this share isn't the same trade. */
const MAX_OVER_SHARE = 0.01;
const LATE_AFTER_MS = 10 * 60_000;

/** Relay's answer didn't match the request. Never shown word for word. */
export class RelayMismatch extends Error {}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const same = (a: unknown, b: string): boolean => typeof a === "string" && a.toLowerCase() === b.toLowerCase();

export const isSolanaAddress = (v: unknown): v is string => typeof v === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);

function units(v: unknown): number {
  const n = typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : NaN;
  if (!Number.isSafeInteger(n)) throw new RelayMismatch("unreadable amount");
  return n;
}

/** An amount in a network's smallest unit, in millionths of a dollar (rounded down). */
function microsOf(v: unknown, decimals: number): number {
  if (typeof v !== "string" || !/^\d{1,33}$/.test(v)) throw new RelayMismatch("unreadable amount");
  const n = Number(BigInt(v) / BigInt(10) ** BigInt(decimals - 6));
  if (!Number.isSafeInteger(n)) throw new RelayMismatch("unreadable amount");
  return n;
}

/** Base58 is case sensitive; 0x addresses aren't. */
const sameAddress = (route: RelayRoute, a: unknown, b: string) => (route === "solana" ? a === b : same(a, b));

export interface QuoteRequest {
  route: RelayRoute;
  recipient: string;
  /** The person's own wallet on the sending side, able to recover money Relay can't send back by itself. */
  recovery: string | null;
  /** Rivaly pays Relay's fee. */
  free?: boolean;
}

/** The body for POST /quote/v3. The address it returns takes any amount, on any network of the route. */
export function quoteBody(q: QuoteRequest) {
  const network = ROUTE_NETWORK[q.route];
  const sender = REFUND_TO_SENDER[q.route];
  return {
    user: sender,
    recipient: q.recipient,
    originChainId: network.chainId,
    originCurrency: network.usdc,
    destinationChainId: ELYSIUM_CHAIN_ID,
    destinationCurrency: ELYSIUM_USDC,
    amount: exampleUnits(network),
    tradeType: "EXACT_INPUT",
    useDepositAddress: true,
    refundTo: sender,
    ...(q.recovery ? { recoveryAddress: q.recovery } : {}),
    ...(q.free ? RIVALY_PAYS : {}),
    includeProtocolData: true,
  };
}

/**
 * The body for POST /price: what the example becomes from one network, with the
 * cost of a deposit address in it (on Ethereum that's most of the fee). Names no
 * one's wallet.
 */
export function priceBody(network: RelayNetwork, free = false) {
  const sender = REFUND_TO_SENDER[network.route];
  return {
    user: sender,
    recipient: NOBODY.evm,
    originChainId: network.chainId,
    originCurrency: network.usdc,
    destinationChainId: ELYSIUM_CHAIN_ID,
    destinationCurrency: ELYSIUM_USDC,
    amount: exampleUnits(network),
    tradeType: "EXACT_INPUT",
    useDepositAddress: true,
    refundTo: sender,
    ...(free ? RIVALY_PAYS : {}),
  };
}

/** What arrives, never more than was sent. */
function arriving(got: number, sent: number, free: boolean): number {
  if (got <= 0 || got > sent * (free ? 1 + MAX_OVER_SHARE : 1)) throw new RelayMismatch("destination amount");
  return Math.min(got, sent);
}

/** What arrives, once both ends of the answer are what was asked for. */
export function readPrice(raw: unknown, network: RelayNetwork, free = false): number {
  const details = obj(obj(raw).details);
  const sent = obj(details.currencyIn);
  const sentToken = obj(sent.currency);
  if (sentToken.chainId !== network.chainId) throw new RelayMismatch("origin network");
  if (!sameAddress(network.route, sentToken.address, network.usdc)) throw new RelayMismatch("origin token");
  if (sent.amount !== exampleUnits(network)) throw new RelayMismatch("origin amount");
  const out = obj(details.currencyOut);
  const outToken = obj(out.currency);
  if (outToken.chainId !== ELYSIUM_CHAIN_ID) throw new RelayMismatch("destination network");
  if (!same(outToken.address, ELYSIUM_USDC)) throw new RelayMismatch("destination token");
  const arrive = arriving(units(out.amount), EXAMPLE_MICROS, free);
  if (EXAMPLE_MICROS - arrive > EXAMPLE_MICROS * MAX_FEE_SHARE) throw new RelayMismatch("fee too high");
  return arrive;
}

/** Checks a /quote/v3 answer against the request and returns what the screen needs. */
export function readQuote(raw: unknown, q: QuoteRequest): RelayQuote {
  const body = obj(raw);
  const details = obj(body.details);
  if (!same(details.recipient, q.recipient)) throw new RelayMismatch("recipient");

  const arriveMicros = readPrice(raw, ROUTE_NETWORK[q.route], q.free);

  // The order itself: every payment in it must be USDC to this wallet.
  const order = obj(obj(obj(body.protocol).v2).orderData);
  const payout = obj(order.output);
  const payments = list(payout.payments).map(obj);
  if (payout.chainId !== ELYSIUM_ORDER_NAME || payments.length === 0) throw new RelayMismatch("order");
  if (!payments.every((p) => same(p.recipient, q.recipient) && same(p.currency, ELYSIUM_USDC))) throw new RelayMismatch("order recipient");
  if (list(payout.calls).length > 0) throw new RelayMismatch("order calls");

  const steps = list(body.steps).map(obj);
  const deposit = obj(steps[0]?.depositAddress);
  if (steps.length !== 1 || deposit.type !== "open") throw new RelayMismatch("deposit step");
  const address = deposit.address;
  const valid = q.route === "solana" ? isSolanaAddress(address) : typeof address === "string" && isAddress(address);
  if (!valid || address === REFUND_TO_SENDER[q.route]) throw new RelayMismatch("deposit address");
  // The wallet's own address would work on Elysium only: money sent to it elsewhere wouldn't show up.
  if (same(address, q.recipient) || same(address, ROUTE_NETWORK[q.route].usdc) || same(address, ELYSIUM_USDC)) throw new RelayMismatch("deposit address");

  const seconds = Number(details.timeEstimate);
  return {
    route: q.route,
    address: address as string,
    arriveMicros,
    seconds: Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 0,
  };
}

function stateOf(r: Json, startedAt: number, now: number, arrivesOn: number = ELYSIUM_CHAIN_ID): RelayDepositState | null {
  const data = obj(r.data);
  const stillGoing: RelayDepositState = now - startedAt > LATE_AFTER_MS ? "late" : "moving";
  switch (r.status) {
    case "success":
      // Only money that was paid out on the network it was meant for has arrived.
      return list(data.outTxs).some((t) => obj(t).chainId === arrivesOn) ? "arrived" : stillGoing;
    case "refund":
      return "refunded";
    case "failure":
      // Relay retries or refunds a failure by itself, unless the refund failed too.
      return data.refundFailReason ? "failed" : "late";
    case "depositing":
    case "pending":
    case "submitted":
      return stillGoing;
    case "waiting":
      // Nothing sent yet, unless a payment is already attached.
      return list(data.inTxs).length > 0 ? stillGoing : null;
    default:
      return null;
  }
}

function arrivedMicros(data: Json): number | null {
  const out = obj(obj(obj(obj(data.route).actual).destination).outputCurrency);
  const token = obj(out.currency);
  if (token.chainId !== ELYSIUM_CHAIN_ID || !same(token.address, ELYSIUM_USDC)) return null;
  try {
    return units(out.amount);
  } catch {
    return null;
  }
}

/**
 * The deposits in a GET /requests/v3 answer, newest first. Anything that isn't
 * for this address and this wallet is dropped.
 */
export function readDeposits(raw: unknown, route: RelayRoute, address: string, recipient: string, now = Date.now()): RelayDeposit[] {
  const out: RelayDeposit[] = [];
  for (const r of list(obj(raw).requests).map(obj)) {
    const at = obj(r.depositAddress).address;
    if (!sameAddress(route, at, address) || !same(r.recipient, recipient)) continue;
    if (typeof r.id !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(r.id)) continue;
    const created = Date.parse(String(r.createdAt));
    if (Number.isNaN(created)) continue;
    // An address is made before the money is sent, so the payment's own time is the start.
    const paid = Number(obj(list(obj(r.data).inTxs)[0]).timestamp);
    const startedAt = Number.isFinite(paid) && paid > 0 ? paid * 1000 : Math.max(created, Date.parse(String(r.updatedAt)) || 0);
    const state = stateOf(r, startedAt, now);
    if (!state) continue;
    out.push({
      id: r.id,
      state,
      arrivedMicros: state === "arrived" ? arrivedMicros(obj(r.data)) : null,
      startedAt: new Date(startedAt).toISOString(),
    });
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

// ── Withdrawals: the other way round ──────────────────────────────────

export interface WithdrawRequest {
  network: RelayNetwork;
  /** The person's address on that network. */
  recipient: string;
  /** Their own Rivaly wallet: where it comes from, and where it goes back to. */
  wallet: string;
  amountCents: number;
  /** Rivaly pays Relay's fee. */
  free?: boolean;
}

const withdrawMicros = (cents: number): number => cents * 10_000;

/** The body for POST /price: what a withdrawal comes to. Names no one's wallet. */
export function withdrawPriceBody(network: RelayNetwork, amountCents: number, free = false) {
  return {
    user: NOBODY.evm,
    recipient: NOBODY[network.route],
    refundTo: NOBODY.evm,
    originChainId: ELYSIUM_CHAIN_ID,
    originCurrency: ELYSIUM_USDC,
    destinationChainId: network.chainId,
    destinationCurrency: network.usdc,
    amount: String(withdrawMicros(amountCents)),
    tradeType: "EXACT_INPUT",
    useDepositAddress: true,
    strict: true,
    ...(free ? RIVALY_PAYS : {}),
  };
}

/** The body for POST /quote/v3. The address it returns takes this one payment only; a second would be sent back. */
export function withdrawQuoteBody(q: WithdrawRequest) {
  return {
    ...withdrawPriceBody(q.network, q.amountCents, q.free),
    user: q.wallet,
    recipient: q.recipient,
    refundTo: q.wallet,
    recoveryAddress: q.wallet,
    slippageTolerance: WITHDRAW_SLIPPAGE,
    includeProtocolData: true,
  };
}

export interface WithdrawPrice {
  arriveMicros: number;
  seconds: number;
}

/** What arrives, once both ends of the answer are what was asked for. */
export function readWithdrawPrice(raw: unknown, network: RelayNetwork, amountCents: number, free = false): WithdrawPrice {
  const details = obj(obj(raw).details);
  const sending = withdrawMicros(amountCents);
  const sent = obj(details.currencyIn);
  const sentToken = obj(sent.currency);
  if (sentToken.chainId !== ELYSIUM_CHAIN_ID) throw new RelayMismatch("origin network");
  if (!same(sentToken.address, ELYSIUM_USDC)) throw new RelayMismatch("origin token");
  if (sent.amount !== String(sending)) throw new RelayMismatch("origin amount");
  const out = obj(details.currencyOut);
  const outToken = obj(out.currency);
  if (outToken.chainId !== network.chainId) throw new RelayMismatch("destination network");
  if (!sameAddress(network.route, outToken.address, network.usdc)) throw new RelayMismatch("destination token");
  const arriveMicros = arriving(microsOf(out.amount, network.decimals), sending, free);
  if (sending - arriveMicros > sending * MAX_WITHDRAW_FEE_SHARE) throw new RelayMismatch("fee too high");
  const seconds = Number(details.timeEstimate);
  return { arriveMicros, seconds: Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 0 };
}

/**
 * Checks a one-time address before any money is sent to it. The order behind it
 * has to pay this person's address, in USDC, on the network they picked, and
 * give the money back to nobody but them.
 */
export function readWithdrawQuote(raw: unknown, q: WithdrawRequest): WithdrawPrice & { payTo: string } {
  const { network, recipient, wallet } = q;
  const body = obj(raw);
  if (!sameAddress(network.route, obj(body.details).recipient, recipient)) throw new RelayMismatch("recipient");
  const price = readWithdrawPrice(raw, network, q.amountCents, q.free);

  const order = obj(obj(obj(body.protocol).v2).orderData);
  const payout = obj(order.output);
  const payments = list(payout.payments).map(obj);
  if (payout.chainId !== network.id || payments.length !== 1) throw new RelayMismatch("order");
  const [payment] = payments;
  if (!sameAddress(network.route, payment.recipient, recipient) || !sameAddress(network.route, payment.currency, network.usdc)) throw new RelayMismatch("order recipient");
  if (microsOf(payment.minimumAmount, network.decimals) < price.arriveMicros * 0.99) throw new RelayMismatch("order amount");
  if (list(payout.calls).length > 0) throw new RelayMismatch("order calls");
  const refunds = list(order.inputs).flatMap((i) => list(obj(i).refunds).map(obj));
  const theirs = (r: Json) => (r.chainId === ELYSIUM_ORDER_NAME ? same(r.recipient, wallet) : r.chainId === network.id && sameAddress(network.route, r.recipient, recipient));
  if (!refunds.every(theirs)) throw new RelayMismatch("order refund");

  const steps = list(body.steps).map(obj);
  const { address, type } = obj(steps[0]?.depositAddress);
  if (steps.length !== 1 || type !== "strict") throw new RelayMismatch("deposit step");
  if (typeof address !== "string" || !isAddress(address)) throw new RelayMismatch("deposit address");
  if ([REFUND_TO_SENDER.evm, wallet, recipient, ELYSIUM_USDC, network.usdc].some((a) => same(address, a))) throw new RelayMismatch("deposit address");
  return { ...price, payTo: getAddress(address) };
}

/** Relay's word on one withdrawal, from a GET /requests/v3 answer. Null until Relay has the money. */
export function readWithdrawal(
  raw: unknown,
  w: { payTo: string; network: RelayNetwork; recipient: string; startedAt: number },
  now = Date.now(),
): { state: RelayDepositState; reference: string; arrivedMicros: number | null } | null {
  let found: ReturnType<typeof readWithdrawal> = null;
  for (const r of list(obj(raw).requests).map(obj)) {
    if (!same(obj(r.depositAddress).address, w.payTo) || !sameAddress(w.network.route, r.recipient, w.recipient)) continue;
    if (typeof r.id !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(r.id)) continue;
    const state = stateOf(r, w.startedAt, now, w.network.chainId);
    if (!state) continue;
    // Someone else could send to the same address later; that never changes what happened to this payment.
    if (found?.state === "arrived" || (found && state !== "arrived")) continue;
    found = { state, reference: r.id, arrivedMicros: state === "arrived" ? paidOut(obj(r.data), w.network) : null };
  }
  return found;
}

function paidOut(data: Json, network: RelayNetwork): number | null {
  const out = obj(obj(obj(obj(data.route).actual).destination).outputCurrency);
  const token = obj(out.currency);
  if (token.chainId !== network.chainId || !sameAddress(network.route, token.address, network.usdc)) return null;
  try {
    return microsOf(out.amount, network.decimals);
  } catch {
    return null;
  }
}
