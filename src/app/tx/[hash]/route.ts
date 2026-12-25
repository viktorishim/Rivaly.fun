// Receipt links: /tx/<hash> opens the explorer of the network the transaction
// was on (testnet or mainnet), looked up in our own records. A hash we don't
// know opens on the active network's explorer.

import { unstable_cache } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { publicCopies, type Copy } from "@/lib/public-copy";
import { activeNetwork, explorerBase, NETWORK_CHAIN } from "@/lib/chain/config";
import { syncNetwork } from "@/lib/chain/network";

// Which network a receipt is on is the same for everyone who opens it.
async function lookUp(hash: string): Promise<Copy<number | null>> {
  const db = createAdminClient();
  const [tx, wt] = await Promise.all([
    db.from("chain_txs").select("chain_id").eq("tx_hash", hash).maybeSingle(),
    db.from("wallet_transactions").select("chain_id").eq("tx_signature", hash).limit(1).maybeSingle(),
  ]);
  const failed = tx.error ?? wt.error;
  if (failed) throw new Error(failed.message);
  return { at: Date.now(), value: (tx.data as { chain_id?: number } | null)?.chain_id ?? (wt.data as { chain_id?: number } | null)?.chain_id ?? null };
}

const chainOf = publicCopies<number | null>(
  { any: unstable_cache(lookUp, ["tx-chain"], { revalidate: 20 }), slot: unstable_cache((hash: string, slot: number) => (void slot, lookUp(hash)), ["tx-chain-slot"], { revalidate: 60 }) },
  { maxAgeMs: 30_000, localMs: 10_000, retryMs: 3_000 },
  { newKeys: 50 },
);

export async function GET(_request: Request, { params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) return new Response("Not a transaction", { status: 404 });
  let chainId = await chainOf(hash).catch(() => null);
  if (!chainId) {
    const n = await syncNetwork();
    chainId = NETWORK_CHAIN[n === "mainnet" ? "mainnet" : "testnet"].id;
  }
  const base = explorerBase(chainId) ?? explorerBase(NETWORK_CHAIN[activeNetwork() === "mainnet" ? "mainnet" : "testnet"].id);
  if (!base) return new Response("No explorer for this network yet", { status: 404 });
  return Response.redirect(`${base}/tx/${hash}`, 302);
}
