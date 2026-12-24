// Deposits from other networks, carried by Relay (relay.link).
// Public values only, safe in the browser.

/**
 * An address works for a family of networks, not for one. The same 0x address
 * takes USDC or USDT on every network marked "evm" below; Solana has its own.
 */
export type RelayRoute = "evm" | "solana";
export const isRelayRoute = (v: unknown): v is RelayRoute => v === "evm" || v === "solana";

export interface RelayNetwork {
  id: "base" | "bnb" | "arbitrum" | "optimism" | "polygon" | "ethereum" | "solana";
  name: string;
  route: RelayRoute;
  /** Relay's number for the network. */
  chainId: number;
  usdc: string;
  decimals: number;
}

// Only networks where Relay takes both USDC and USDT, so the screen can say
// "USDC or USDT" without exceptions: a coin Relay doesn't take can be lost.
export const RELAY_NETWORKS: readonly RelayNetwork[] = [
  { id: "base", name: "Base", route: "evm", chainId: 8453, usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6 },
  { id: "bnb", name: "BNB", route: "evm", chainId: 56, usdc: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", decimals: 18 },
  { id: "arbitrum", name: "Arbitrum", route: "evm", chainId: 42161, usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", decimals: 6 },
  { id: "optimism", name: "Optimism", route: "evm", chainId: 10, usdc: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", decimals: 6 },
  { id: "polygon", name: "Polygon", route: "evm", chainId: 137, usdc: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", decimals: 6 },
  { id: "ethereum", name: "Ethereum", route: "evm", chainId: 1, usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
  { id: "solana", name: "Solana", route: "solana", chainId: 792703809, usdc: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6 },
];

/** The network a route's address is asked for on. */
export const ROUTE_NETWORK: Record<RelayRoute, RelayNetwork> = { evm: RELAY_NETWORKS[0], solana: RELAY_NETWORKS[6] };

/** The example every price is shown for. People can send any amount. */
export const EXAMPLE_DOLLARS = 20;
/** Smaller deposits lose too much to the fee, and may be too small to send back. */
export const RELAY_MIN_DOLLARS = 5;

export interface RelayQuote {
  route: RelayRoute;
  /** Where to send the money. Only ever fills to this account's wallet. */
  address: string;
  /** What Relay expects to arrive from the example amount, in millionths of a dollar. */
  arriveMicros: number;
  seconds: number;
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
  state: RelayDepositState;
  /** What arrived, in millionths of a dollar, when Relay says. */
  arrivedMicros: number | null;
  startedAt: string;
}
