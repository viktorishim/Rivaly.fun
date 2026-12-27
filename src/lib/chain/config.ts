// Elysium (EVM) settings: the chain, its RPC and Rivaly's contract addresses.
// Public values only — no keys here (those live in ./server.ts, server-only).
// Fails closed: anything missing or malformed means `chainConfig()` is null and
// nothing that touches the chain runs. See contracts/DEPLOYMENTS.md.

import { defineChain, getAddress, isAddress, type Address, type Chain } from "viem";

export const PERMIT2_ADDRESS: Address = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
/** USDC has 6 decimals; the app counts cents. */
export const UNITS_PER_CENT = BigInt(10_000);

export const elysiumTestnet = defineChain({
  id: 99_801,
  name: "Elysium Testnet",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc-elysium-testnet.t.conduit.xyz"] } },
  blockExplorers: { default: { name: "Elysium Explorer", url: "https://test-explorer.elysium.kinetiq.xyz" } },
  testnet: true,
});

export const elysium = defineChain({
  id: 99_901,
  name: "Elysium",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.elysium.kinetiq.xyz"] } },
  blockExplorers: { default: { name: "Elysium Explorer", url: "https://elysium.kinetiq.xyz" } },
});

const CHAINS: Record<number, Chain> = { [elysiumTestnet.id]: elysiumTestnet, [elysium.id]: elysium };

/**
 * Where wallet history starts reading on each chain: the block Rivaly's
 * contracts (and Test USDC) were deployed in. Nothing of ours exists before it.
 * Mainnet's is set with the contract addresses (ELYSIUM_MAINNET_FROM_BLOCK);
 * the Admin switch refuses to go live without it.
 */
export function historyFromBlock(chainId: number): bigint | null {
  if (chainId === elysiumTestnet.id) return BigInt(34_755_508);
  const raw = process.env.ELYSIUM_MAINNET_FROM_BLOCK?.trim() ?? "";
  return chainId === elysium.id && /^[1-9]\d*$/.test(raw) ? BigInt(raw) : null;
}

/** The chain the browser talks to (NEXT_PUBLIC_ELYSIUM_CHAIN_ID; testnet unless it names mainnet). */
export const publicElysiumChain: Chain = Number(process.env.NEXT_PUBLIC_ELYSIUM_CHAIN_ID) === elysium.id ? elysium : elysiumTestnet;

/** A transaction's receipt link: /tx/<hash> opens the explorer of the network it was on. */
export function elysiumTxUrl(hash: string): string | null {
  return /^0x[0-9a-fA-F]{64}$/.test(hash) ? `/tx/${hash}` : null;
}

/** Each network's explorer (ELYSIUM_MAINNET_EXPLORER_URL overrides mainnet's). */
export function explorerBase(chainId: number): string | null {
  if (chainId === elysium.id) return process.env.ELYSIUM_MAINNET_EXPLORER_URL?.trim() || elysium.blockExplorers?.default.url || null;
  return elysiumTestnet.blockExplorers?.default.url ?? null;
}

/**
 * The two networks Rivaly can run on. Exactly one is active at a time; which
 * one lives in the database (platform_settings.network) and is switched from
 * Admin → Settings (network.ts). Each has its own settings:
 *   testnet  ELYSIUM_CHAIN_ID, ELYSIUM_USDC, ELYSIUM_ROOMS, … (as before)
 *   mainnet  ELYSIUM_MAINNET_USDC, ELYSIUM_MAINNET_ROOMS, … (chain id fixed)
 */
export type Network = "testnet" | "mainnet";
export const NETWORK_CHAIN: Record<Network, Chain> = { testnet: elysiumTestnet, mainnet: elysium };
export const ENV_PREFIX: Record<Network, string> = { testnet: "ELYSIUM_", mainnet: "ELYSIUM_MAINNET_" };

export function networkOfChain(chainId: number): Network | null {
  return chainId === elysium.id ? "mainnet" : chainId === elysiumTestnet.id ? "testnet" : null;
}

export interface ChainConfig {
  chain: Chain;
  rpcUrl: string;
  usdc: Address;
  rooms: Address;
  transfers: Address;
  /** RivalyTips. Null until it is deployed on this network: tips are then off. */
  tips?: Address | null;
}

type Env = Record<string, string | undefined>;

function address(env: Env, name: string): Address | null {
  const value = env[name]?.trim();
  return value && isAddress(value) ? getAddress(value) : null;
}

/**
 * Reads and checks one network's settings; null if any is missing or malformed.
 * Without `network`, the testnet names are read and ELYSIUM_CHAIN_ID may name
 * either chain (as before). With it, the chain must be that network's: mainnet
 * settings pointing at testnet, or the reverse, are refused.
 */
export function readChainConfig(env: Env, network?: Network): ChainConfig | null {
  const p = network ? ENV_PREFIX[network] : "ELYSIUM_";
  const chain = network === "mainnet" ? CHAINS[Number(env[`${p}CHAIN_ID`] ?? elysium.id)] : CHAINS[Number(env[`${p}CHAIN_ID`])];
  if (!chain) return null;
  if (network && chain.id !== NETWORK_CHAIN[network].id) return null;
  const usdc = address(env, `${p}USDC`);
  const rooms = address(env, `${p}ROOMS`);
  const transfers = address(env, `${p}TRANSFERS`);
  if (!usdc || !rooms || !transfers) return null;
  if (new Set([usdc, rooms, transfers, PERMIT2_ADDRESS]).size !== 4) return null;
  const rpcUrl = env[`${p}RPC_URL`]?.trim() || chain.rpcUrls.default.http[0];
  if (!/^https:\/\//.test(rpcUrl)) return null;
  const tips = address(env, `${p}TIPS`);
  if (tips && [usdc, rooms, transfers, PERMIT2_ADDRESS].includes(tips)) return null;
  return { chain, rpcUrl, usdc, rooms, transfers, tips };
}

// The active network, as last read from the database by network.ts. Until it
// has been read, testnet (what every deployment ran before the switch existed):
// mainnet is only ever used after the database said so. "unknown" means the
// database couldn't be read and the last answer is too old: nothing runs.
let active: Network | "unknown" = "testnet";
const configs = new Map<Network, ChainConfig | null>();
let testOverride: ChainConfig | null | undefined;

export function activeNetwork(): Network | "unknown" {
  return active;
}

/** network.ts only: records what the database says. */
export function setActiveNetwork(n: Network | "unknown"): void {
  active = n;
}

export function networkConfig(network: Network): ChainConfig | null {
  if (!configs.has(network)) configs.set(network, readChainConfig(process.env, network));
  return configs.get(network)!;
}

/** The active network's settings, or null when it isn't set up (or unknown). */
export function chainConfig(): ChainConfig | null {
  if (testOverride !== undefined) return testOverride;
  return active === "unknown" ? null : networkConfig(active);
}

/**
 * Tests only: run the Elysium code against another chain (a local anvil, whose
 * RPC isn't https). `undefined` goes back to reading the environment. Refused
 * in production builds.
 */
export function setChainConfigForTests(c: ChainConfig | null | undefined): void {
  if (process.env.NODE_ENV === "production") throw new Error("setChainConfigForTests is for tests only.");
  testOverride = c;
}

export function chainConfigured(): boolean {
  return chainConfig() !== null;
}

export function centsToUnits(cents: number | bigint): bigint {
  const c = BigInt(cents);
  if (c < BigInt(0)) throw new RangeError("negative amount");
  return c * UNITS_PER_CENT;
}
