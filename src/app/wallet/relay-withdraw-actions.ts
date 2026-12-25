"use server";

// Withdrawals to other networks (lib/relay/withdraw.ts): works out who's asking,
// which wallet is theirs and whether the switch is on. Like the ordinary
// withdrawal, it stays open to a suspended account: it's their money.

import { moneyBlocked } from "@/lib/chain/network";
import { prepareSend, SEND_UNAVAILABLE, submitSend } from "@/lib/chain/send-flow";
import type { SendSignatures } from "@/lib/chain/sends";
import { elysiumReady, evmAddress } from "@/lib/chain/stake-flow";
import { relayApi } from "@/lib/relay/api";
import { relayFree, relaySwitches } from "@/lib/relay/flow";
import type { RelayWithdrawal } from "@/lib/relay/networks";
import { freeLeft, sendWithdrawal, startWithdrawal, WITHDRAW_OFF, withdrawalsOf, withdrawPrice, type SendWithdrawalResult, type StartInput, type StartResult, type Withdrawer, type WithdrawPriceResult } from "@/lib/relay/withdraw";
import { createAdminClient } from "@/lib/supabase/admin";
import { limited, onMainnet, signedInUser, TOO_MANY } from "./relay-session";

async function walletOf(userId: string): Promise<Withdrawer | null> {
  const { data } = await createAdminClient().from("profiles").select("evm_wallet_address").eq("id", userId).maybeSingle();
  const wallet = evmAddress(data?.evm_wallet_address);
  return wallet && { userId, wallet };
}

/** Whether Rivaly pays the fee on this person's next withdrawal. */
async function covers(userId: string): Promise<boolean> {
  const db = createAdminClient();
  return (await relayFree(db, userId)) && (await freeLeft(db, userId));
}

/** Who may send right now, or why not. */
async function sender(): Promise<Withdrawer | { error: string }> {
  const userId = await signedInUser();
  if (!userId) return { error: "Sign in to withdraw." };
  if (limited("withdraw", userId)) return { error: TOO_MANY };
  const blocked = await moneyBlocked();
  if (blocked) return { error: blocked };
  if (!elysiumReady()) return { error: SEND_UNAVAILABLE };
  if (!(await onMainnet()) || !(await relaySwitches(createAdminClient(), userId)).withdrawals) return { error: WITHDRAW_OFF };
  return (await walletOf(userId)) ?? { error: "Your wallet isn't ready yet. Reopen the app and try again." };
}

export async function relayWithdrawPrice(network: string, amountCents: number): Promise<WithdrawPriceResult> {
  const userId = await signedInUser();
  if (!userId) return { ok: false, error: "Sign in to withdraw." };
  if (limited("withdrawPrice", userId)) return { ok: false, error: TOO_MANY };
  if (!(await onMainnet()) || !(await relaySwitches(createAdminClient(), userId)).withdrawals) return { ok: false, error: WITHDRAW_OFF };
  return withdrawPrice(relayApi, network, amountCents, await covers(userId));
}

export async function prepareRelayWithdraw(input: StartInput): Promise<StartResult> {
  const me = await sender();
  if ("error" in me) return { ok: false, error: me.error };
  const db = createAdminClient();
  return startWithdrawal(db, relayApi, me, input ?? {}, (to, cents, pin) => prepareSend(db, me.userId, me.wallet, to, cents, pin), await covers(me.userId));
}

export async function submitRelayWithdraw(draft: unknown, sigs: SendSignatures): Promise<SendWithdrawalResult> {
  const me = await sender();
  if ("error" in me) return { ok: false, error: me.error };
  const db = createAdminClient();
  return sendWithdrawal(db, me, draft, sigs, (d, s) => submitSend(db, me.userId, me.wallet, d, s));
}

/** Null when it can't be read right now: the screen keeps what it has. */
export async function relayWithdrawals(): Promise<RelayWithdrawal[] | null> {
  const userId = await signedInUser();
  if (!userId || limited("withdrawStatus", userId)) return null;
  if (!(await onMainnet())) return [];
  const me = await walletOf(userId);
  return me && withdrawalsOf(createAdminClient(), relayApi, me);
}
