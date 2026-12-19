// Receipt links: /tx/<hash> opens the explorer of the network the transaction
// was on (testnet or mainnet), looked up in our own records. A hash we don't
// know opens on the active network's explorer.

import { createAdminClient } from "@/lib/supabase/admin";
import { activeNetwork, explorerBase, NETWORK_CHAIN } from "@/lib/chain/config";
import { syncNetwork } from "@/lib/chain/network";

export async function GET(_request: Request, { params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) return new Response("Not a transaction", { status: 404 });
  const db = createAdminClient();
  const [{ data: tx }, { data: wt }] = await Promise.all([
    db.from("chain_txs").select("chain_id").eq("tx_hash", hash).maybeSingle(),
    db.from("wallet_transactions").select("chain_id").eq("tx_signature", hash).limit(1).maybeSingle(),
  ]);
  let chainId = (tx as { chain_id?: number } | null)?.chain_id ?? (wt as { chain_id?: number } | null)?.chain_id ?? null;
  if (!chainId) {
    const n = await syncNetwork();
    chainId = NETWORK_CHAIN[n === "mainnet" ? "mainnet" : "testnet"].id;
  }
  const base = explorerBase(chainId) ?? explorerBase(NETWORK_CHAIN[activeNetwork() === "mainnet" ? "mainnet" : "testnet"].id);
  if (!base) return new Response("No explorer for this network yet", { status: 404 });
  return Response.redirect(`${base}/tx/${hash}`, 302);
}
