"use server";

// The Elysium wallet's history: catches the log up to the
// chain, then returns the user's Elysium rows labelled for the list. Uses only
// the signed-in user's own saved wallet; every row comes off the chain
// (lib/chain/history.ts).

import { syncNetwork } from "@/lib/chain/network";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { chainConfig } from "@/lib/chain/config";
import { chainLogReader } from "@/lib/chain/server";
import { evmAddress } from "@/lib/chain/stake-flow";
import { tipsByTx } from "@/lib/tips/flow";
import { historyLabel, syncElysiumHistory, type HistoryLabel } from "@/lib/chain/history";

export interface ElysiumHistoryRow {
  id: string;
  label: HistoryLabel;
  /** A tip: who was on the other side, by the username they have now. */
  tip?: string;
  incoming: boolean;
  amountMicros: number;
  txHash: string;
  createdAt: string;
}

export async function elysiumWalletHistory(): Promise<ElysiumHistoryRow[]> {
  await syncNetwork();
  const cfg = chainConfig();
  if (!cfg) return [];
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];
  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("evm_wallet_address").eq("id", user.id).maybeSingle();
  const wallet = evmAddress(profile?.evm_wallet_address);
  if (!wallet) return [];

  try {
    await syncElysiumHistory(admin, chainLogReader(), cfg, user.id, wallet);
  } catch (e) {
    // The network was slow or refused: the list shows what's logged and catches up next time.
    console.error("[history] elysium sync failed", e);
  }

  // Elysium rows only: their hashes are 0x…, Solana signatures never are.
  const { data } = await admin
    .from("wallet_transactions")
    .select("id, type, amount_micros, counterparty_address, tx_signature, created_at")
    .eq("user_id", user.id)
    // Test moves stay out of a real-money history.
    .eq("chain_id", cfg.chain.id)
    .like("tx_signature", "0x%")
    .order("created_at", { ascending: false })
    .limit(200);
  const rows = (data ?? []) as { id: string; type: "deposit" | "withdrawal"; amount_micros: number; counterparty_address: string | null; tx_signature: string; created_at: string }[];
  const tips = cfg.tips ? await tipsByTx(admin, user.id, rows.map((r) => r.tx_signature)) : null;
  const tipName = (hash: string) => {
    const t = tips?.get(hash.toLowerCase());
    return t && (t.username ? `@${t.username}` : "a closed account");
  };
  return rows.map((r) => ({
    id: r.id,
    label: historyLabel(cfg, r.type, r.counterparty_address),
    tip: tipName(r.tx_signature),
    incoming: r.type === "deposit",
    amountMicros: Number(r.amount_micros),
    txHash: r.tx_signature,
    createdAt: r.created_at,
  }));
}
