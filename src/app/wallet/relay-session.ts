// Shared by the Relay server actions (relay-actions.ts, relay-withdraw-actions.ts):
// who's asking, how often, and whether Relay can be used here at all.

import { chainConfig } from "@/lib/chain/config";
import { syncNetwork } from "@/lib/chain/network";
import { relayKey } from "@/lib/relay/api";
import { relayFits } from "@/lib/relay/flow";
import { createClient } from "@/lib/supabase/server";

const PER_MINUTE = { address: 10, status: 40, prices: 10, withdrawPrice: 40, withdraw: 10, withdrawStatus: 40 } as const;
const hits = new Map<string, { count: number; resetAt: number }>();

export function limited(kind: keyof typeof PER_MINUTE, userId: string): boolean {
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
export const TOO_MANY = "That's a lot of tries. Wait a minute and try again.";

export async function signedInUser(): Promise<string | null> {
  const {
    data: { user },
  } = await (await createClient()).auth.getUser();
  return user?.id ?? null;
}

export const onMainnet = async () => (await syncNetwork()) === "mainnet" && relayFits(chainConfig()) && relayKey() !== null;
