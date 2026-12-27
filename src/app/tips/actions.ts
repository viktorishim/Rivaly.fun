"use server";

// Tips: who's asking and which wallet is theirs; the rest is lib/tips/flow.ts.

import { moneyBlocked, syncNetwork } from "@/lib/chain/network";
import { elysiumReady, evmAddress } from "@/lib/chain/stake-flow";
import { allowance } from "@/lib/allowance";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { findPeople, personById, prepareTip, readSlip, submitTip, TIPS_OFF, tipsOn, type PrepareTipResult, type Sender, type TipPerson, type TipResult, type TipSlip } from "@/lib/tips/flow";
import type { TipSignatures } from "@/lib/tips/draft";

// Per server, whoever is asking. Far above real use.
const maySearch = allowance(200, 10_000);

async function signedInId(): Promise<string | null> {
  const {
    data: { user },
  } = await (await createClient()).auth.getUser();
  return user?.id ?? null;
}

async function sender(): Promise<Sender | { error: string }> {
  const blocked = await moneyBlocked();
  if (blocked) return { error: blocked };
  if (!elysiumReady()) return { error: TIPS_OFF };
  const userId = await signedInId();
  if (!userId) return { error: "Sign in to send a tip." };
  const { data } = await createAdminClient().from("profiles").select("evm_wallet_address").eq("id", userId).maybeSingle();
  const wallet = evmAddress(data?.evm_wallet_address);
  return wallet ? { userId, wallet } : { error: "Your wallet isn't ready yet. Reopen the app and try again." };
}

export async function searchTipPeople(term: string): Promise<TipPerson[]> {
  const userId = await signedInId();
  if (!userId || !maySearch()) return [];
  const admin = createAdminClient();
  return (await tipsOn(admin, userId)) ? findPeople(admin, userId, String(term)) : [];
}

/** Someone picked from their profile or a message: their name now, and whether they can receive. */
export async function findTipPerson(id: string): Promise<TipPerson | null> {
  const userId = await signedInId();
  if (!userId || !maySearch()) return null;
  const admin = createAdminClient();
  return (await tipsOn(admin, userId)) ? personById(admin, String(id)) : null;
}

export async function prepareTipAction(toId: string, amountCents: number, pin?: string): Promise<PrepareTipResult> {
  const me = await sender();
  if ("error" in me) return { ok: false, error: me.error };
  return prepareTip(createAdminClient(), me, { toId: String(toId), amountCents: Number(amountCents) }, pin);
}

export async function submitTipAction(tip: { toId: string; note?: string | null; roomId?: string | null }, draftJson: unknown, sigs: TipSignatures): Promise<TipResult> {
  const me = await sender();
  if ("error" in me) return { ok: false, error: me.error };
  return submitTip(createAdminClient(), me, { toId: String(tip?.toId), note: tip?.note, roomId: tip?.roomId }, draftJson, sigs);
}

/** A tip you were sent. Readable even while tips are switched off: it already happened. */
export async function openTipSlip(tipId: string): Promise<TipSlip | null> {
  const userId = await signedInId();
  if (!userId) return null;
  await syncNetwork();
  return readSlip(createAdminClient(), userId, String(tipId));
}
