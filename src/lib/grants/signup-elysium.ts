// Server-only. The sign-up grant on Elysium: Test USDC from
// the Elysium welcome wallet (ELYSIUM_WELCOME_KEY) to the account's Elysium
// wallet, sent through the transaction queue like every other Elysium send,
// so it's written down before it's broadcast and never sent twice.
// The reservation (start_signup_grant) and every rule stay in signup.ts and
// the database; this only sends a grant that's already been reserved.
//
//   sendElysiumGrant()       balance check → row marked 'sent' → queue → confirmed / failed / still going
//   recoverElysiumGrants()   finishes 'sent' grants from their queue rows (settle cron)

import { encodeFunctionData, formatEther, type Address } from "viem";
import type { createAdminClient } from "@/lib/supabase/admin";
import { testUsdcAbi } from "../chain/abi.ts";
import { centsToUnits, chainConfig } from "../chain/config.ts";
import { settleJob, type TxRow } from "../chain/queue.ts";
import { chainReader, roleAddress, roleConfigured } from "../chain/server.ts";
import { elysiumReady, evmAddress, queueDeps } from "../chain/stake-flow.ts";
import { usdcCents } from "../chain/stakes.ts";

type Admin = ReturnType<typeof createAdminClient>;

/** Gas for a token transfer on Elysium is a tiny fraction of this. */
const MIN_HYPE = 0.001;

export type ElysiumGrantResult = "sent" | "low_balance" | "failed" | "pending";

/** Elysium grants can be sent: chain settings, the queue's relayer and the welcome key are all set. */
export function elysiumGrantsReady(): boolean {
  return elysiumReady() && roleConfigured("welcome");
}

/** The Elysium welcome wallet's address and balances — for /admin → Finance. Null when not configured. */
export async function elysiumWelcomeStatus(): Promise<{ address: string; usdcCents: number; hype: number } | null> {
  const cfg = chainConfig();
  if (!cfg || !roleConfigured("welcome")) return null;
  const address = roleAddress("welcome");
  const reader = chainReader();
  const [cents, wei] = await Promise.all([usdcCents(reader, cfg, address), reader.getBalance({ address })]);
  return { address, usdcCents: cents, hype: Number(formatEther(wei)) };
}

const grantKey = (userId: string, attempt: number) => `signup_grant:${userId}:${attempt}`;

async function setRow(admin: Admin, userId: string, patch: Record<string, unknown>) {
  await admin.from("signup_grants").update({ ...patch, updated_at: new Date().toISOString() }).eq("user_id", userId);
}

/** Moves a grant to its final state from its queue row; "pending" while it's still going. */
async function finish(admin: Admin, userId: string, row: TxRow): Promise<ElysiumGrantResult> {
  if (row.status === "confirmed" && row.tx_hash) {
    await setRow(admin, userId, { status: "confirmed", tx_signature: row.tx_hash, confirmed_at: new Date().toISOString() });
    return "sent";
  }
  if (row.status === "reverted" || row.status === "cancelled") {
    // Never sent, or sent and refused: nothing left the welcome wallet.
    await setRow(admin, userId, { status: "failed", tx_signature: row.tx_hash, error: row.last_error?.slice(0, 200) ?? `${row.status} on-chain` });
    return "failed";
  }
  if (row.tx_hash) await setRow(admin, userId, { tx_signature: row.tx_hash });
  return "pending";
}

/**
 * Sends a reserved grant (signup_grants row 'pending', chain 'elysium').
 * "low_balance": nothing was sent; the caller releases the reservation.
 */
export async function sendElysiumGrant(admin: Admin, userId: string, wallet: string, cents: number): Promise<ElysiumGrantResult> {
  const cfg = chainConfig();
  const to = evmAddress(wallet);
  if (!cfg || !to) return "failed";

  const welcome = await elysiumWelcomeStatus();
  if (!welcome || welcome.usdcCents < cents || welcome.hype < MIN_HYPE) return "low_balance";

  // Written down before anything is queued: if this request dies, recovery
  // finds the job by this attempt's key instead of sending again.
  const { data: prev } = await admin.from("signup_grants").select("attempts").eq("user_id", userId).maybeSingle();
  const attempt = Number((prev as { attempts?: number } | null)?.attempts ?? 0) + 1;
  await setRow(admin, userId, { status: "sent", attempts: attempt, tx_signature: null });

  const row = await settleJob(queueDeps(admin), {
    key: grantKey(userId, attempt),
    role: "welcome",
    kind: "signup_grant",
    to: cfg.usdc,
    data: encodeFunctionData({ abi: testUsdcAbi, functionName: "transfer", args: [to as Address, centsToUnits(cents)] }),
    userId,
    ref: { grant_cents: cents, to },
  });
  return finish(admin, userId, row);
}

/** Elysium grants left 'sent' or 'pending' (a request died, or the chain was slow): finish each. */
export async function recoverElysiumGrants(admin: Admin): Promise<number> {
  if (!elysiumGrantsReady()) return 0;
  const { data } = await admin
    .from("signup_grants")
    .select("user_id, attempts, status, updated_at")
    .eq("chain", "elysium")
    .in("status", ["sent", "pending"])
    .limit(50);
  const deps = queueDeps(admin);
  let resolved = 0;
  for (const g of (data ?? []) as { user_id: string; attempts: number; status: string; updated_at: string }[]) {
    if (g.status === "pending") {
      // Reserved but the request died before it was marked sent: nothing was sent.
      if (Date.now() - new Date(g.updated_at).getTime() > 5 * 60_000) {
        await setRow(admin, g.user_id, { status: "failed", error: "interrupted before sending" });
        resolved++;
      }
      continue;
    }
    const row = await deps.store.byKey(grantKey(g.user_id, g.attempts));
    if (!row) {
      // Marked 'sent' but never queued (the request died in between): nothing was sent.
      // Only after a wait, so a live request that's about to queue it is left alone.
      if (Date.now() - new Date(g.updated_at).getTime() <= 5 * 60_000) continue;
      await setRow(admin, g.user_id, { status: "failed", error: "interrupted before sending" });
      resolved++;
      continue;
    }
    if ((await finish(admin, g.user_id, row)) !== "pending") resolved++;
  }
  return resolved;
}
