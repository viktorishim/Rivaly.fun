// Reads Relay's answers and refuses anything that isn't exactly what was asked
// for. A deposit address is where someone sends real money, so nothing from
// Relay reaches the screen unless its networks, tokens, amount and recipient
// all match our own values.

import { isAddress } from "viem";
import { EXAMPLE_DOLLARS, ROUTE_NETWORK, type RelayDeposit, type RelayDepositState, type RelayNetwork, type RelayQuote, type RelayRoute } from "./networks.ts";
import { isTronAddress } from "./tron.ts";

export const ELYSIUM_CHAIN_ID = 99_901;
export const ELYSIUM_USDC = "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65";
/** Relay's name for Elysium inside an order. */
const ELYSIUM_ORDER_NAME = "elysium";
/** Stands in for a person when only a price is asked for. */
const NOBODY = "0x000000000000000000000000000000000000dEaD";
/** Relay's documented value for "send refunds back to whoever sent the money". */
export const REFUND_TO_SENDER = { evm: "0x0000000000000000000000000000000000000000", solana: "11111111111111111111111111111111" } as const;
/** Tron has no such value: Relay has to be given an address there. */
const refundsGoTo = (route: RelayRoute, own: string): string => (route === "tron" ? own : REFUND_TO_SENDER[route]);

const EXAMPLE_MICROS = EXAMPLE_DOLLARS * 1_000_000;
/** The example amount in a network's own smallest unit. */
const exampleUnits = (n: RelayNetwork): string => `${EXAMPLE_DOLLARS}${"0".repeat(n.decimals)}`;
/** A fee above this share of the amount is refused. */
const MAX_FEE_SHARE: Record<RelayRoute, number> = { evm: 0.1, solana: 0.1, tron: 0.2 };
/** The most the example may come to. USDT, on Tron, can be worth a touch more than USDC. */
const MOST: Record<RelayRoute, number> = { evm: EXAMPLE_MICROS, solana: EXAMPLE_MICROS, tron: EXAMPLE_MICROS * 1.01 };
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

/** Base58 (Solana, Tron) is case sensitive; 0x addresses aren't. */
const sameAddress = (route: RelayRoute, a: unknown, b: string) => (route === "evm" ? same(a, b) : a === b);

export interface QuoteRequest {
  route: RelayRoute;
  recipient: string;
  /** The person's own wallet on the sending side, able to recover money Relay can't send back by itself. */
  recovery: string | null;
  /** Tron only: the person's own address, for a payment that fails. */
  refundTo?: string | null;
}

/** The body for POST /quote/v3. The address it returns takes any amount, on any network of the route. */
export function quoteBody(q: QuoteRequest) {
  const network = ROUTE_NETWORK[q.route];
  if (q.route === "tron" && !isTronAddress(q.refundTo)) throw new RelayMismatch("no refund address");
  const sender = refundsGoTo(q.route, q.refundTo ?? "");
  return {
    user: sender,
    recipient: q.recipient,
    originChainId: network.chainId,
    originCurrency: network.token,
    destinationChainId: ELYSIUM_CHAIN_ID,
    destinationCurrency: ELYSIUM_USDC,
    amount: exampleUnits(network),
    tradeType: "EXACT_INPUT",
    useDepositAddress: true,
    refundTo: sender,
    ...(q.recovery ? { recoveryAddress: q.recovery } : {}),
    includeProtocolData: true,
  };
}

/**
 * The body for POST /price: what the example becomes from one network, with the
 * cost of a deposit address in it (on Ethereum that's most of the fee). Names no
 * one's wallet.
 */
export function priceBody(network: RelayNetwork) {
  const sender = refundsGoTo(network.route, network.token);
  return {
    user: sender,
    recipient: NOBODY,
    originChainId: network.chainId,
    originCurrency: network.token,
    destinationChainId: ELYSIUM_CHAIN_ID,
    destinationCurrency: ELYSIUM_USDC,
    amount: exampleUnits(network),
    tradeType: "EXACT_INPUT",
    useDepositAddress: true,
    refundTo: sender,
  };
}

/** What arrives, once both ends of the answer are what was asked for. */
export function readPrice(raw: unknown, network: RelayNetwork): number {
  const details = obj(obj(raw).details);
  const sent = obj(details.currencyIn);
  const sentToken = obj(sent.currency);
  if (sentToken.chainId !== network.chainId) throw new RelayMismatch("origin network");
  if (!sameAddress(network.route, sentToken.address, network.token)) throw new RelayMismatch("origin token");
  if (sent.amount !== exampleUnits(network)) throw new RelayMismatch("origin amount");
  const out = obj(details.currencyOut);
  const outToken = obj(out.currency);
  if (outToken.chainId !== ELYSIUM_CHAIN_ID) throw new RelayMismatch("destination network");
  if (!same(outToken.address, ELYSIUM_USDC)) throw new RelayMismatch("destination token");
  const arrive = units(out.amount);
  if (arrive <= 0 || arrive > MOST[network.route]) throw new RelayMismatch("destination amount");
  if (EXAMPLE_MICROS - arrive > EXAMPLE_MICROS * MAX_FEE_SHARE[network.route]) throw new RelayMismatch("fee too high");
  return arrive;
}

/** Checks a /quote/v3 answer against the request and returns what the screen needs. */
export function readQuote(raw: unknown, q: QuoteRequest): RelayQuote {
  const body = obj(raw);
  const details = obj(body.details);
  if (!same(details.recipient, q.recipient)) throw new RelayMismatch("recipient");

  const arriveMicros = readPrice(raw, ROUTE_NETWORK[q.route]);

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
  const valid = { evm: typeof address === "string" && isAddress(address), solana: isSolanaAddress(address), tron: isTronAddress(address) }[q.route];
  if (!valid || address === refundsGoTo(q.route, q.refundTo ?? "")) throw new RelayMismatch("deposit address");
  // The wallet's own address would work on Elysium only: money sent to it elsewhere wouldn't show up.
  if (same(address, q.recipient) || same(address, ROUTE_NETWORK[q.route].token) || same(address, ELYSIUM_USDC)) throw new RelayMismatch("deposit address");

  const seconds = Number(details.timeEstimate);
  return {
    route: q.route,
    address: address as string,
    arriveMicros,
    seconds: Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 0,
    refundTo: q.route === "tron" ? (q.refundTo ?? null) : null,
  };
}

function stateOf(r: Json, startedAt: number, now: number): RelayDepositState | null {
  const data = obj(r.data);
  const stillGoing: RelayDepositState = now - startedAt > LATE_AFTER_MS ? "late" : "moving";
  switch (r.status) {
    case "success":
      // Only money that was paid out on Elysium has arrived.
      return list(data.outTxs).some((t) => obj(t).chainId === ELYSIUM_CHAIN_ID) ? "arrived" : stillGoing;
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
      route,
      state,
      arrivedMicros: state === "arrived" ? arrivedMicros(obj(r.data)) : null,
      startedAt: new Date(startedAt).toISOString(),
    });
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
