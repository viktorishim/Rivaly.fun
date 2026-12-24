"use server";

import { after } from "next/server";
import { verifyDynamicToken } from "@/lib/dynamic-jwt";
import { grantSignupBonus } from "@/lib/grants/signup";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export type SyncWalletResult = { filled: boolean; address: string | null };

/**
 * Fills a signed-in account's missing wallet address from a fresh, verified
 * Dynamic token. The sign-in bridge only saves the address if Dynamic had
 * already provisioned the embedded wallet at that moment — often it hasn't,
 * which left accounts with no wallet (and nothing to stake from) until their
 * next full login. This closes that gap without one.
 *
 * Safe by construction: the token is verified server-side, it must belong to
 * the same Dynamic user as the signed-in profile, and an existing address is
 * never changed — only a missing one filled (same rule as the bridge).
 */
export async function syncWalletAddress(dynamicJwt: string | null | undefined): Promise<SyncWalletResult> {
  if (!dynamicJwt) return { filled: false, address: null };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { filled: false, address: null };

  let dynamicUser;
  try {
    dynamicUser = await verifyDynamicToken(dynamicJwt);
  } catch {
    return { filled: false, address: null };
  }
  if (!dynamicUser.walletAddress) return { filled: false, address: null };

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("profiles")
    .update({ dynamic_wallet_address: dynamicUser.walletAddress })
    .eq("id", user.id)
    .eq("dynamic_user_id", dynamicUser.dynamicUserId)
    .is("dynamic_wallet_address", null)
    .select("dynamic_wallet_address")
    .maybeSingle();
  if (error || !data) return { filled: false, address: null };
  // The wallet just arrived — a new account's sign-up grant can go now.
  after(() => grantSignupBonus(user.id).then(() => undefined, () => undefined));
  return { filled: true, address: data.dynamic_wallet_address as string };
}

/**
 * Saves a signed-in account's Elysium (EVM) wallet address, read from a
 * fresh, verified Dynamic token. The same rules as the
 * Solana address above: the token must belong to the same Dynamic user as
 * the signed-in profile, only Dynamic's embedded wallet counts
 * (embeddedEvmAddress), and an address once saved is never changed. One
 * wallet = one account is enforced by the database (a unique index): an
 * address already on another account is refused, and logged.
 */
export async function syncEvmWalletAddress(dynamicJwt: string | null | undefined): Promise<SyncWalletResult> {
  if (!dynamicJwt) return { filled: false, address: null };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { filled: false, address: null };

  let dynamicUser;
  try {
    dynamicUser = await verifyDynamicToken(dynamicJwt);
  } catch {
    return { filled: false, address: null };
  }
  if (!dynamicUser.evmWalletAddress) return { filled: false, address: null };

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("profiles")
    .update({ evm_wallet_address: dynamicUser.evmWalletAddress })
    .eq("id", user.id)
    .eq("dynamic_user_id", dynamicUser.dynamicUserId)
    .is("evm_wallet_address", null)
    .select("evm_wallet_address")
    .maybeSingle();
  if (error) {
    // 23505: the address is already on another account. Never moved or shared.
    if (error.code === "23505") console.error(`[wallet] Elysium address for ${user.id} is already on another account`);
    return { filled: false, address: null };
  }
  if (!data) return { filled: false, address: null };
  return { filled: true, address: data.evm_wallet_address as string };
}
