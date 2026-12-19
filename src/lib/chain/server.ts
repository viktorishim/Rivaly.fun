// Server-only. The ONLY module that reads Rivaly's Elysium keys — never import it
// from a client component. Three keys, three jobs (SPEC §1):
//   relayer   submits stakes users signed, refunds before kick-off, pays out; pays gas
//   resolver  posts results, nothing else
//   welcome   sends sign-up grants (a plain wallet, no contract role)
// A stolen relayer key can't decide a result; a stolen resolver key can't stake;
// neither can send a room's money anywhere but its own stakers.
//
// Fails closed: without the chain settings (config.ts) or the key a job needs,
// that job throws ChainError and nothing is sent. Keys are never logged.

import {
  createPublicClient,
  createWalletClient,
  http,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  type Chain,
  type HttpTransport,
  type PrivateKeyAccount,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { activeNetwork, chainConfig, ENV_PREFIX, type ChainConfig } from "./config.ts";

if (typeof window !== "undefined") {
  throw new Error("src/lib/chain/server.ts must never be bundled for the browser.");
}

export class ChainError extends Error {}

export type Role = "relayer" | "resolver" | "welcome" | "guardian";

// guardian is optional: with it the server holds a room whose result on chain
// isn't ours (the guardian can only stop things); without it, it only alerts.
const KEY_NAME: Record<Role, string> = { relayer: "RELAYER_KEY", resolver: "RESOLVER_KEY", welcome: "WELCOME_KEY", guardian: "GUARDIAN_KEY" };

/** The env var holding a role's key on the active network (mainnet keys are separate). */
function keyEnv(role: Role): string {
  const n = activeNetwork();
  return `${ENV_PREFIX[n === "mainnet" ? "mainnet" : "testnet"]}${KEY_NAME[role]}`;
}

function config(): ChainConfig {
  const c = chainConfig();
  if (!c) throw new ChainError("Elysium isn't configured.");
  return c;
}

// One client per chain: switching networks never reuses the other chain's.
const readers = new Map<number, PublicClient>();

/** Reads only. Safe for any server code that needs chain state. */
export function chainReader(): PublicClient {
  const c = config();
  let r = readers.get(c.chain.id);
  if (!r) {
    r = createPublicClient({ chain: c.chain, transport: http(c.rpcUrl, { retryCount: 2, timeout: 15_000 }) }) as PublicClient;
    readers.set(c.chain.id, r);
  }
  return r;
}

const logReaders = new Map<number, PublicClient>();

/**
 * Reads a wallet's history. Always the network's own endpoint: providers cap how
 * many blocks one search may cover, and a wallet's history spans millions.
 */
export function chainLogReader(): PublicClient {
  const { chain } = config();
  let r = logReaders.get(chain.id);
  if (!r) {
    r = createPublicClient({ chain, transport: http(chain.rpcUrls.default.http[0], { retryCount: 3, timeout: 15_000 }) }) as PublicClient;
    logReaders.set(chain.id, r);
  }
  return r;
}

function account(role: Role): PrivateKeyAccount {
  const name = keyEnv(role);
  const raw = process.env[name]?.trim();
  if (!raw) throw new ChainError(`${name} isn't set.`);
  const hex = (raw.startsWith("0x") ? raw : `0x${raw}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) throw new ChainError(`${name} isn't a valid private key.`);
  return privateKeyToAccount(hex);
}

export function roleConfigured(role: Role): boolean {
  try {
    account(role);
    return chainConfig() !== null;
  } catch {
    return false;
  }
}

/** The public address of a role's key (for Admin and the reconcile job). */
export function roleAddress(role: Role): Address {
  return account(role).address;
}

const walletCache = new Map<string, WalletClient<HttpTransport, Chain, PrivateKeyAccount>>();

/**
 * A signer for one role. Only the transaction queue (Phase 4 step 3) should send
 * with it: one sender per key, so nonces never collide across server instances.
 */
export function signerFor(role: Role): WalletClient<HttpTransport, Chain, PrivateKeyAccount> {
  const c = config();
  const cacheKey = `${c.chain.id}:${role}`;
  const hit = walletCache.get(cacheKey);
  if (hit) return hit;
  const client = createWalletClient({
    account: account(role),
    chain: c.chain,
    transport: http(c.rpcUrl, { retryCount: 0, timeout: 20_000 }),
  });
  walletCache.set(cacheKey, client);
  return client;
}

/**
 * Checks a user's signature before anything is sent. Uses the chain, so smart
 * wallets (ERC-1271) are checked the same way Permit2 will check them.
 */
export async function verifyUserSignature(
  typedData: Parameters<PublicClient["verifyTypedData"]>[0] extends infer P ? Omit<P & object, "signature" | "address"> : never,
  signer: Address,
  signature: Hex,
): Promise<boolean> {
  try {
    return await chainReader().verifyTypedData({
      ...(typedData as object),
      address: signer,
      signature,
    } as Parameters<PublicClient["verifyTypedData"]>[0]);
  } catch {
    return false;
  }
}
