// Server-only. The sign-up grant: a new account's starting balance (default
// $5 Test USDC), sent to its own Elysium wallet so it's simply part of the
// normal balance — no bonus bucket, no wagering strings. Sent from Rivaly's
// separate Elysium welcome wallet (signup-elysium.ts), never the contract.
// Rules live in the database (start_signup_grant): once per account and per
// wallet, new accounts only, daily cap, admin switch.
//
// Fails closed: no key → nothing sends. Low welcome-wallet balance → the
// reservation is released and the settle cron retries later.

import { moneyPaused, syncNetwork } from "@/lib/chain/network";
import { createAdminClient } from "@/lib/supabase/admin";
import { chainConfig } from "@/lib/chain/config";
import { elysiumGrantsReady, recoverElysiumGrants, sendElysiumGrant } from "./signup-elysium";
import { recoverFaucetClaims } from "./faucet";

export type GrantResult = "sent" | "off" | "ineligible" | "low_balance" | "failed" | "pending";

const db = () => createAdminClient();

async function setRow(userId: string, patch: Record<string, unknown>) {
  await db().from("signup_grants").update({ ...patch, updated_at: new Date().toISOString() }).eq("user_id", userId);
}

/**
 * Give one user their grant if they're due it. Safe to call as often as you
 * like (every sign-in, wallet sync, cron pass): the database reservation is
 * what decides, so it can never pay twice.
 */
export async function grantSignupBonus(userId: string): Promise<GrantResult> {
  // A testnet welcome only: never on mainnet, and never while money is paused.
  if ((await syncNetwork()) !== "testnet" || (await moneyPaused()).paused) return "off";
  if (chainConfig() === null || !elysiumGrantsReady()) return "off";
  const { data: existing } = await db().from("signup_grants").select("status").eq("user_id", userId).maybeSingle();
  if (existing && existing.status !== "failed") return existing.status === "confirmed" ? "ineligible" : "pending";

  const { data: reserved, error } = await db().rpc("start_signup_grant", { p_user: userId, p_chain: "elysium" });
  const row = (reserved as { wallet: string; cents: number }[] | null)?.[0];
  if (error || !row) return "ineligible";
  return grantOnElysium(userId, row.wallet, Number(row.cents));
}

async function grantOnElysium(userId: string, wallet: string, cents: number): Promise<GrantResult> {
  try {
    const r = await sendElysiumGrant(db(), userId, wallet, cents);
    if (r === "low_balance") {
      // Release the reservation (it shouldn't count toward today's cap) — the cron retries.
      await db().from("signup_grants").delete().eq("user_id", userId).eq("status", "pending");
      console.warn("[signup-grant] Elysium welcome wallet is low — grants paused until it's topped up");
    }
    return r;
  } catch (e) {
    const { data: now } = await db().from("signup_grants").select("status").eq("user_id", userId).maybeSingle();
    // Not yet queued → safe to mark failed and retry. Queued → recovery finishes it from the queue.
    if (now?.status === "pending") await setRow(userId, { status: "failed", error: e instanceof Error ? e.message.slice(0, 200) : "error" });
    return now?.status === "sent" ? "pending" : "failed";
  }
}

/**
 * Cron pass (runs with settlement, every minute): recover in-flight grants,
 * then pay anyone eligible who hasn't been — new wallets that arrived late,
 * retries after a failure or a low-balance pause.
 */
export async function runSignupGrants(): Promise<{ recovered: number; sent: number; skipped: string | null }> {
  await syncNetwork();
  if (!elysiumGrantsReady()) return { recovered: 0, sent: 0, skipped: "no welcome key set" };
  const recovered = (await recoverElysiumGrants(db())) + (await recoverFaucetClaims(db()).catch(() => 0));
  const { data: s } = await db().from("platform_settings").select("signup_grant_enabled, signup_grant_since").eq("id", true).maybeSingle();
  if (!s?.signup_grant_enabled) return { recovered, sent: 0, skipped: "switched off" };
  if ((await moneyPaused()).paused) return { recovered, sent: 0, skipped: "money paused" };

  const { data: due } = await db()
    .from("profiles")
    .select("id, signup_grants(status, attempts)")
    .gte("created_at", s.signup_grant_since)
    .not("evm_wallet_address", "is", null)
    .is("banned_at", null)
    .order("created_at", { ascending: true })
    .limit(200);
  const todo = (due ?? [])
    .filter((p) => {
      const g = (p.signup_grants as unknown as { status: string; attempts: number } | null) ?? null;
      return !g || (g.status === "failed" && g.attempts < 3);
    })
    .slice(0, 10);

  let sent = 0;
  for (const p of todo) {
    const r = await grantSignupBonus(p.id);
    if (r === "sent") sent++;
    if (r === "low_balance") return { recovered, sent, skipped: "welcome wallet low" };
  }
  return { recovered, sent, skipped: null };
}
