"use server";

import { moneyBlocked } from "@/lib/chain/network";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { claimElysiumHostFees } from "@/lib/chain/fees";
import { elysiumReady, evmAddress } from "@/lib/chain/stake-flow";

// Claiming host earnings: the whole claimable balance in one transfer from
// the RivalyRooms contract to your Elysium wallet ($1 minimum, chain/fees.ts).
// The claim is recorded before anything is sent, and anything that doesn't
// finish here is settled by the settlement cron — landed → confirmed,
// failed → released back to claimable. One claim in flight per host,
// enforced in the database.

export type ClaimResult =
  | { ok: true; cents: number; signature: string; landed: boolean }
  | { ok: false; error: string };

export async function claimHostEarnings(): Promise<ClaimResult> {
  const blocked = await moneyBlocked();
  if (blocked) return { ok: false, error: blocked };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Sign in to claim." };

  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("evm_wallet_address").eq("id", user.id).maybeSingle();
  const evmWallet = evmAddress(profile?.evm_wallet_address);
  if (!elysiumReady()) return { ok: false, error: "Claims are paused right now — try again soon." };
  if (!evmWallet) return { ok: false, error: "Your wallet is still being set up — try again in a moment." };

  const r = await claimElysiumHostFees(admin, user.id, evmWallet).catch(() => ({ ok: false as const, error: "Couldn't start the claim — try again." }));
  return r.ok ? { ok: true, cents: r.cents, signature: r.txHash ?? "", landed: r.landed } : { ok: false, error: r.error };
}
