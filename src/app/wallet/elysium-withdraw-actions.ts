"use server";

// Gasless Elysium withdrawals (Phase 5, step 5f): who's asking and which
// wallet is theirs; the rest is lib/chain/send-flow.ts.
//
// Any account with an Elysium wallet can withdraw from it, even if the Elysium
// switch is later turned off for them: it's their money.

import { moneyBlocked } from "@/lib/chain/network";
import type { Address } from "viem";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { elysiumReady, evmAddress } from "@/lib/chain/stake-flow";
import { prepareSend, SEND_UNAVAILABLE, submitSend, type PrepareSendResult, type SendResult } from "@/lib/chain/send-flow";
import type { SendSignatures } from "@/lib/chain/sends";
import { verifyIdentityProof } from "@/lib/dynamic-jwt";
import { pinRequired, pinStatus, savePin } from "@/lib/withdraw-pin/gate";
import type { IdentityProof } from "@/lib/withdraw-pin/proof";
import type { PinStep, SavePinResult } from "@/lib/withdraw-pin/types";

async function ownWallet(): Promise<{ userId: string; wallet: Address } | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sign in to withdraw." };
  const { data: profile } = await createAdminClient().from("profiles").select("evm_wallet_address").eq("id", user.id).maybeSingle();
  const wallet = evmAddress(profile?.evm_wallet_address);
  if (!wallet) return { error: "Your wallet isn't ready yet — reopen the app and try again." };
  return { userId: user.id, wallet };
}

export async function prepareElysiumWithdraw(to: string, amountCents: number, pin?: string): Promise<PrepareSendResult> {
  const blocked = await moneyBlocked();
  if (blocked) return { ok: false, error: blocked };
  if (!elysiumReady()) return { ok: false, error: SEND_UNAVAILABLE };
  const me = await ownWallet();
  if ("error" in me) return { ok: false, error: me.error };
  return prepareSend(createAdminClient(), me.userId, me.wallet, String(to), Number(amountCents), pin);
}

export async function submitElysiumWithdraw(draftJson: unknown, sigs: SendSignatures): Promise<SendResult> {
  const blocked = await moneyBlocked();
  if (blocked) return { ok: false, error: blocked };
  if (!elysiumReady()) return { ok: false, error: SEND_UNAVAILABLE };
  const me = await ownWallet();
  if ("error" in me) return { ok: false, error: me.error };
  return submitSend(createAdminClient(), me.userId, me.wallet, draftJson, sigs);
}

/**
 * Whether this account needs a withdrawal PIN, and where it stands, so the
 * sheet opens on the right screen. Only a hint: prepare and submit decide.
 */
export async function withdrawPinStatus(): Promise<PinStep | null> {
  const me = await ownWallet();
  if ("error" in me) return null;
  try {
    return await pinStatus(createAdminClient(), me.userId);
  } catch {
    return null;
  }
}

/**
 * Creates or changes the withdrawal PIN. `identityProof` is Dynamic's pass for
 * a check made in the last few minutes (lib/withdraw-pin/proof.ts), and it has
 * to belong to this account. Being signed in isn't enough.
 */
export async function saveWithdrawPin(pin: string, identityProof: string, change: boolean): Promise<SavePinResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Sign in to withdraw." };
  const admin = createAdminClient();
  const CHECK_AGAIN: SavePinResult = { ok: false, checkAgain: true, error: "We couldn't confirm it's you. Try again." };

  let proof: IdentityProof;
  try {
    proof = await verifyIdentityProof(String(identityProof));
  } catch (e) {
    console.error("[withdraw] identity check refused", e instanceof Error ? e.message : "unknown error");
    return CHECK_AGAIN;
  }

  try {
    if (!(await pinRequired(admin, user.id))) return { ok: false, error: "Withdrawal PINs aren't on yet." };
    const { data: profile, error } = await admin.from("profiles").select("dynamic_user_id").eq("id", user.id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!profile?.dynamic_user_id || profile.dynamic_user_id !== proof.dynamicUserId) return CHECK_AGAIN;
    return await savePin(admin, user.id, pin, proof, change === true);
  } catch (e) {
    console.error("[withdraw] saving the PIN failed", e instanceof Error ? e.message : "unknown error");
    return { ok: false, error: "Couldn't save your PIN. Try again in a moment." };
  }
}
