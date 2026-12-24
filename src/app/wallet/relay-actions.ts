"use server";

// Deposits from other networks (lib/relay/flow.ts): works out who's asking and
// whether the switch is on. Nothing here takes a wallet address from the browser.

import { chainConfig } from "@/lib/chain/config";
import { syncNetwork } from "@/lib/chain/network";
import { relayApi, relayKey } from "@/lib/relay/api";
import { RELAY_OFF, relayAddress, relayDepositsOf, relayFits, relayFlagOn, relayPrices, type RelayQuoteResult } from "@/lib/relay/flow";
import type { RelayDeposit, RelayPrices, RelayRoute } from "@/lib/relay/networks";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

const PER_MINUTE = { address: 10, status: 40, prices: 10 } as const;
const hits = new Map<string, { count: number; resetAt: number }>();

function limited(kind: keyof typeof PER_MINUTE, userId: string): boolean {
  const now = Date.now();
  const key = `${kind}:${userId}`;
  const h = hits.get(key);
  if (!h || now > h.resetAt) {
    hits.set(key, { count: 1, resetAt: now + 60_000 });
    if (hits.size > 5000) for (const [k, v] of hits) if (now > v.resetAt) hits.delete(k);
    return false;
  }
  h.count++;
  return h.count > PER_MINUTE[kind];
}

async function signedInUser(): Promise<string | null> {
  const {
    data: { user },
  } = await (await createClient()).auth.getUser();
  return user?.id ?? null;
}

const onMainnet = async () => (await syncNetwork()) === "mainnet" && relayFits(chainConfig()) && relayKey() !== null;

export async function relayDepositAddress(route: RelayRoute): Promise<RelayQuoteResult> {
  const userId = await signedInUser();
  if (!userId) return { ok: false, error: "Sign in to add money." };
  if (limited("address", userId)) return { ok: false, error: "That's a lot of tries. Wait a minute and try again." };
  const db = createAdminClient();
  if (!(await onMainnet()) || !(await relayFlagOn(db))) return { ok: false, error: RELAY_OFF };
  return relayAddress(db, relayApi, userId, route);
}

/** Both addresses in one request. Each is a promise, so the browser shows each one the moment it's ready. */
export async function relayDepositStart(): Promise<Record<RelayRoute, Promise<RelayQuoteResult>>> {
  const all = (error: string) => ({ evm: Promise.resolve({ ok: false as const, error }), solana: Promise.resolve({ ok: false as const, error }) });
  const userId = await signedInUser();
  if (!userId) return all("Sign in to add money.");
  if (limited("address", userId)) return all("That's a lot of tries. Wait a minute and try again.");
  const db = createAdminClient();
  if (!(await onMainnet()) || !(await relayFlagOn(db))) return all(RELAY_OFF);
  const one = (route: RelayRoute) => relayAddress(db, relayApi, userId, route).catch(() => ({ ok: false as const, error: "Check your connection and try again." }));
  return { evm: one("evm"), solana: one("solana") };
}

/** Null when it can't be read right now: the screen keeps what it has. */
export async function relayDeposits(): Promise<RelayDeposit[] | null> {
  const userId = await signedInUser();
  if (!userId || limited("status", userId)) return null;
  if (!(await onMainnet())) return [];
  return relayDepositsOf(createAdminClient(), relayApi, userId);
}

export async function relayNetworkPrices(): Promise<RelayPrices> {
  const userId = await signedInUser();
  if (!userId || limited("prices", userId) || !(await onMainnet())) return {};
  return relayPrices(relayApi);
}
