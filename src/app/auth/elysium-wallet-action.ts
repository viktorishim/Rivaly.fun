"use server";

import { syncNetwork } from "@/lib/chain/network";
import { createClient } from "@/lib/supabase/server";
import { chainConfig } from "@/lib/chain/config";

/**
 * Should the signed-in user's Elysium wallet be created now? Whenever this
 * deployment has Elysium's chain settings and someone is signed in.
 */
export async function elysiumWalletWanted(): Promise<boolean> {
  await syncNetwork();
  if (!chainConfig()) return false;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return Boolean(user);
}
