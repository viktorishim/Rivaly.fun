// Money to and from other networks, carried by Relay (relay.link).
// Public values only, safe in the browser.

/**
 * An address works for a family of networks, not for one. The same 0x address
 * takes the coins listed for every network marked "evm" below; Solana has its own.
 */
export type RelayRoute = "evm" | "solana";
export const isRelayRoute = (v: unknown): v is RelayRoute => v === "evm" || v === "solana";

export interface RelayNetwork {
  /** Also Relay's name for it inside an order. */
  id: "base" | "bnb" | "arbitrum" | "optimism" | "polygon" | "hyperevm" | "monad" | "mantle" | "avalanche" | "xlayer" | "ethereum" | "solana";
  name: string;
  route: RelayRoute;
  /** Relay's number for the network. */
  chainId: number;
  usdc: string;
  decimals: number;
  /** Set where Relay takes something other than USDC and USDT. Any other coin can be lost. */
  coins?: string;
  /** The smallest amount worth moving, in dollars. */
  min: number;
}

export const RELAY_NETWORKS: readonly RelayNetwork[] = [
  { id: "base", name: "Base", route: "evm", chainId: 8453, usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6, min: 2 },
  { id: "bnb", name: "BNB", route: "evm", chainId: 56, usdc: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", decimals: 18, min: 2 },
  { id: "arbitrum", name: "Arbitrum", route: "evm", chainId: 42161, usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", decimals: 6, min: 2 },
  { id: "optimism", name: "Optimism", route: "evm", chainId: 10, usdc: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", decimals: 6, min: 2 },
  { id: "polygon", name: "Polygon", route: "evm", chainId: 137, usdc: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", decimals: 6, min: 2 },
  { id: "hyperevm", name: "HyperEVM", route: "evm", chainId: 999, usdc: "0xb88339cb7199b77e23db6e890353e22632ba630f", decimals: 6, coins: "USDC or USDT0", min: 2 },
  { id: "monad", name: "Monad", route: "evm", chainId: 143, usdc: "0x754704bc059f8c67012fed69bc8a327a5aafb603", decimals: 6, coins: "USDC or USDT0", min: 2 },
  { id: "mantle", name: "Mantle", route: "evm", chainId: 5000, usdc: "0x09bc4e0d864854c6afb6eb9a9cdf58ac190d0df9", decimals: 6, coins: "USDC or USDT0", min: 2 },
  { id: "avalanche", name: "Avalanche", route: "evm", chainId: 43114, usdc: "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e", decimals: 6, coins: "USDC only", min: 2 },
  { id: "xlayer", name: "X Layer", route: "evm", chainId: 196, usdc: "0xb6ceceab302e2e4948951ee7843fc24e92933061", decimals: 6, coins: "USDC only", min: 2 },
  { id: "ethereum", name: "Ethereum", route: "evm", chainId: 1, usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6, min: 3 },
  { id: "solana", name: "Solana", route: "solana", chainId: 792703809, usdc: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, min: 2 },
];

/** Rivaly covers Relay's fee up to this amount at a time, in dollars. */
export const FREE_UP_TO = 500;

/** Free means all of it arrives, to the nearest cent. Read from Relay's price, never assumed. */
export const isFree = (sentMicros: number, arriveMicros: number): boolean => sentMicros - arriveMicros < 5_000;

export const relayNetwork = (id: unknown): RelayNetwork | null => RELAY_NETWORKS.find((n) => n.id === id) ?? null;

/** The network a route's address is asked for on. */
export const ROUTE_NETWORK: Record<RelayRoute, RelayNetwork> = { evm: relayNetwork("base")!, solana: relayNetwork("solana")! };

/** The example every price is shown for. People can send any amount. */
export const EXAMPLE_DOLLARS = 20;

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

/** A withdrawal can also end before Relay has it: "stopped" means nothing left the wallet. */
export type RelayWithdrawalState = RelayDepositState | "stopped";

export interface RelayWithdrawal {
  id: string;
  state: RelayWithdrawalState;
  network: RelayNetwork["id"];
  to: string;
  amountMicros: number;
  /** What arrived, or what was expected while it's still on its way. */
  arriveMicros: number;
  /** Relay's own id for it, once Relay has it: what support needs. */
  reference: string | null;
  startedAt: string;
}
