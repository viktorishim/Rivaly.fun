// Server-only. Whether a room was played with test money while Rivaly now runs
// on real money: its page says so, and its win is never celebrated or shared.

import { createAdminClient } from "@/lib/supabase/admin";
import { elysium } from "./config.ts";
import { syncNetwork } from "./network.ts";

export async function isTestRoom(roomId: string): Promise<boolean> {
  if ((await syncNetwork()) !== "mainnet") return false;
  const { data } = await createAdminClient().from("rooms").select("chain_id").eq("id", roomId).maybeSingle();
  // Unreadable counts as test money: never present a result as real by mistake.
  return (data as { chain_id?: number } | null)?.chain_id !== elysium.id;
}
