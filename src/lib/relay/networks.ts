// Deposits from other networks, carried by Relay (relay.link).
// Public values only, safe in the browser.

/**
 * An address works for a family of networks, not for one. The same 0x address
 * takes USDC or USDT on every network marked "evm" below; Solana and Tron write
 * addresses their own way, so each has its own.
 */
export type RelayRoute = "evm" | "solana" | "tron";
export const isRelayRoute = (v: unknown): v is RelayRoute => v === "evm" || v === "solana" || v === "tron";

export interface RelayNetwork {
  id: "base" | "bnb" | "arbitrum" | "optimism" | "polygon" | "ethereum" | "solana" | "tron";
  name: string;
  route: RelayRoute;
  /** Relay's number for the network. */
  chainId: number;
  /** The coin prices are asked for in: USDC, or USDT on Tron. */
  token: string;
  decimals: number;
}

// Only networks where Relay takes both USDC and USDT, so the screen can say
// "USDC or USDT": a coin Relay doesn't take can be lost. Tron is USDT only, and
// its own screen says so.
export const RELAY_NETWORKS: readonly RelayNetwork[] = [
  { id: "base", name: "Base", route: "evm", chainId: 8453, token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6 },
  { id: "bnb", name: "BNB", route: "evm", chainId: 56, token: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", decimals: 18 },
  { id: "arbitrum", name: "Arbitrum", route: "evm", chainId: 42161, token: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", decimals: 6 },
  { id: "optimism", name: "Optimism", route: "evm", chainId: 10, token: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", decimals: 6 },
  { id: "polygon", name: "Polygon", route: "evm", chainId: 137, token: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", decimals: 6 },
  { id: "ethereum", name: "Ethereum", route: "evm", chainId: 1, token: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
  { id: "solana", name: "Solana", route: "solana", chainId: 792703809, token: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6 },
  { id: "tron", name: "Tron", route: "tron", chainId: 728126428, token: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t", decimals: 6 },
];

/** The network a route's address is asked for on. */
export const ROUTE_NETWORK: Record<RelayRoute, RelayNetwork> = { evm: RELAY_NETWORKS[0], solana: RELAY_NETWORKS[6], tron: RELAY_NETWORKS[7] };

/** The example every price is shown for. People can send any amount. */
export const EXAMPLE_DOLLARS = 20;
/** Smaller deposits lose too much to the fee, and may be too small to send back. */
export const RELAY_MIN_DOLLARS = 5;
/** Tron costs over $2 a time, whatever the amount. */
export const TRON_MIN_DOLLARS = 20;

export interface RelayQuote {
  route: RelayRoute;
  /** Where to send the money. Only ever fills to this account's wallet. */
  address: string;
  /** What Relay expects to arrive from the example amount, in millionths of a dollar. */
  arriveMicros: number;
  seconds: number;
  /** Tron only: the person's own address, where a payment that fails goes back. */
  refundTo: string | null;
}

/** What arrives from the example amount, by network. One that can't be read is left out. */
export type RelayPrices = Partial<Record<RelayNetwork["id"], number>>;

/**
 *   moving    Relay has the money and is delivering it
 *   late      still moving after ten minutes, or being retried or sent back
 *   arrived   in the Rivaly wallet
 *   refunded  sent back to the wallet it came from
 *   failed    couldn't be delivered or sent back by itself: support has to help
 */
export type RelayDepositState = "moving" | "late" | "arrived" | "refunded" | "failed";

export interface RelayDeposit {
  /** Relay's own id for it: what support needs. */
  id: string;
  route: RelayRoute;
  state: RelayDepositState;
  /** What arrived, in millionths of a dollar, when Relay says. */
  arrivedMicros: number | null;
  startedAt: string;
}
