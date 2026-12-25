// Server-only. Whether a room was played with test money while Rivaly now runs
// on real money: its page says so, and its win is never celebrated or shared.

import { createAdminClient } from "@/lib/supabase/admin";
import { publicCopies, type Copy } from "../public-copy.ts";
import { sharedRead } from "../shared-read.ts";
import { unstable_cache } from "next/cache";
import { elysium } from "./config.ts";
import { syncNetwork } from "./network.ts";

// For what a page says only. Anything that moves money asks syncNetwork itself.
const screenNetwork = sharedRead(() => syncNetwork(), { freshMs: 10_000, retryMs: 3_000, waitMs: 1_000 });

export async function isTestRoom(roomId: string): Promise<boolean> {
  if ((await screenNetwork()) !== "mainnet") return false;
  // Unreadable counts as test money: never present a result as real by mistake.
  return (await chainOf(roomId.toLowerCase()).catch(() => null)) !== elysium.id;
}

// The network a room was made on doesn't change, so every visit shares the answer.
const read = async (roomId: string): Promise<Copy<number | null>> => {
  const { data, error } = await createAdminClient().from("rooms").select("chain_id").eq("id", roomId).maybeSingle();
  if (error) throw new Error(error.message);
  return { at: Date.now(), value: (data as { chain_id?: number } | null)?.chain_id ?? null };
};
const chainOf = publicCopies<number | null>(
  { any: unstable_cache(read, ["room-chain"], { revalidate: 40 }), slot: unstable_cache((id: string, slot: number) => (void slot, read(id)), ["room-chain-slot"], { revalidate: 120 }) },
  { maxAgeMs: 60_000, localMs: 30_000, retryMs: 3_000 },
);
