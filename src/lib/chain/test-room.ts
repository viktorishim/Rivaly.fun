// Server-only. Whether a room was played with test money while Rivaly now runs
// on real money: its page says so, and its win is never celebrated or shared.

import { createAdminClient } from "@/lib/supabase/admin";
import { publicCopies, type Copy } from "../public-copy.ts";
import { unstable_cache } from "next/cache";
import { elysium } from "./config.ts";
import { syncNetwork } from "./network.ts";

// For what a page says only. Anything that moves money asks syncNetwork itself.
// Every server shares one copy, so a new server starting up asks the database nothing.
const readNetwork = async (): Promise<Copy<string>> => {
  const network = await syncNetwork();
  if (network === "unknown") throw new Error("network unknown");
  return { at: Date.now(), value: network };
};
const networks = publicCopies<string>(
  { any: unstable_cache(readNetwork, ["screen-network"], { revalidate: 20 }), slot: unstable_cache((_: string, slot: number) => (void slot, readNetwork()), ["screen-network-slot"], { revalidate: 60 }) },
  { maxAgeMs: 30_000, localMs: 10_000, retryMs: 3_000 },
);
const screenNetwork = () => networks("all").catch(() => "unknown");

export async function isTestRoom(roomId: string): Promise<boolean> {
  if ((await screenNetwork()) !== "mainnet") return false;
  // Unreadable counts as test money: never present a result as real by mistake.
  return (await chainOf(roomId.toLowerCase()).catch(() => null)) !== elysium.id;
}

// The network a room was made on doesn't change, so every visit shares the answer.
const read = async (roomId: string): Promise<Copy<number | null>> => {
  const { data, error } = await createAdminClient({ quick: true }).from("rooms").select("chain_id").eq("id", roomId).maybeSingle();
  if (error) throw new Error(error.message);
  return { at: Date.now(), value: (data as { chain_id?: number } | null)?.chain_id ?? null };
};
const chainOf = publicCopies<number | null>(
  { any: unstable_cache(read, ["room-chain"], { revalidate: 40 }), slot: unstable_cache((id: string, slot: number) => (void slot, read(id)), ["room-chain-slot"], { revalidate: 120 }) },
  { maxAgeMs: 60_000, localMs: 30_000, retryMs: 3_000 },
);
