"use server";

// Deposits from other networks (lib/relay/flow.ts): works out who's asking and
// whether the switch is on. Nothing here takes a wallet address from the browser.

import { relayApi } from "@/lib/relay/api";
import { RELAY_OFF, relayAddress, relayDepositsOf, relayFlagOn, relayFree, relayPrices, type RelayQuoteResult } from "@/lib/relay/flow";
import type { RelayDeposit, RelayPrices, RelayRoute } from "@/lib/relay/networks";
import { createAdminClient } from "@/lib/supabase/admin";
import { limited, onMainnet, signedInUser, TOO_MANY } from "./relay-session";

export async function relayDepositAddress(route: RelayRoute): Promise<RelayQuoteResult> {
  const userId = await signedInUser();
  if (!userId) return { ok: false, error: "Sign in to add money." };
  if (limited("address", userId)) return { ok: false, error: TOO_MANY };
  const db = createAdminClient();
  if (!(await onMainnet()) || !(await relayFlagOn(db, userId))) return { ok: false, error: RELAY_OFF };
  return relayAddress(db, relayApi, userId, route, Date.now(), await relayFree(db, userId));
}

/** Both addresses in one request. Each is a promise, so the browser shows each one the moment it's ready. */
export async function relayDepositStart(): Promise<Record<RelayRoute, Promise<RelayQuoteResult>>> {
  const all = (error: string) => ({ evm: Promise.resolve({ ok: false as const, error }), solana: Promise.resolve({ ok: false as const, error }) });
  const userId = await signedInUser();
  if (!userId) return all("Sign in to add money.");
  if (limited("address", userId)) return all(TOO_MANY);
  const db = createAdminClient();
  if (!(await onMainnet()) || !(await relayFlagOn(db, userId))) return all(RELAY_OFF);
  const free = await relayFree(db, userId);
  const one = (route: RelayRoute) => relayAddress(db, relayApi, userId, route, Date.now(), free).catch(() => ({ ok: false as const, error: "Check your connection and try again." }));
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
  return relayPrices(relayApi, Date.now(), await relayFree(createAdminClient(), userId));
}
