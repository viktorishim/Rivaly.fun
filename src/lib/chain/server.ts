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
import { chainConfig, type ChainConfig } from "./config.ts";

if (typeof window !== "undefined") {
  throw new Error("src/lib/chain/server.ts must never be bundled for the browser.");
}

export class ChainError extends Error {}

export type Role = "relayer" | "resolver" | "welcome";

const KEY_ENV: Record<Role, string> = {
  relayer: "ELYSIUM_RELAYER_KEY",
  resolver: "ELYSIUM_RESOLVER_KEY",
  welcome: "ELYSIUM_WELCOME_KEY",
};

function config(): ChainConfig {
  const c = chainConfig();
  if (!c) throw new ChainError("Elysium isn't configured.");
  return c;
}

let publicCached: PublicClient | null = null;

/** Reads only. Safe for any server code that needs chain state. */
export function chainReader(): PublicClient {
  if (publicCached) return publicCached;
  const c = config();
  publicCached = createPublicClient({ chain: c.chain, transport: http(c.rpcUrl, { retryCount: 2, timeout: 15_000 }) });
  return publicCached;
}

function account(role: Role): PrivateKeyAccount {
  const raw = process.env[KEY_ENV[role]]?.trim();
  if (!raw) throw new ChainError(`${KEY_ENV[role]} isn't set.`);
  const hex = (raw.startsWith("0x") ? raw : `0x${raw}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) throw new ChainError(`${KEY_ENV[role]} isn't a valid private key.`);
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

const walletCache = new Map<Role, WalletClient<HttpTransport, Chain, PrivateKeyAccount>>();

/**
 * A signer for one role. Only the transaction queue should send
 * with it: one sender per key, so nonces never collide across server instances.
 */
export function signerFor(role: Role): WalletClient<HttpTransport, Chain, PrivateKeyAccount> {
  const hit = walletCache.get(role);
  if (hit) return hit;
  const c = config();
  const client = createWalletClient({
    account: account(role),
    chain: c.chain,
    transport: http(c.rpcUrl, { retryCount: 0, timeout: 20_000 }),
  });
  walletCache.set(role, client);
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
