// Server-only. Whether the person looking at a page needs an access code to
// stake, so the screens can say so before they've picked a side. Display only:
// every stake is checked again on the server (lib/chain/team.ts).

import { createAdminClient } from "@/lib/supabase/admin";
import { syncNetwork } from "@/lib/chain/network";
import { teamOnly } from "@/lib/chain/team";

export interface BetaAccess {
  /** Staking is limited to people with a code right now. */
  limited: boolean;
  /** This account can stake (always true when nothing is limited). */
  allowed: boolean;
}

const OPEN: BetaAccess = { limited: false, allowed: true };

// Asked on every page, so the switch is remembered for a moment per server.
const FRESH_MS = 30_000;
let last: { at: number; limited: boolean } | null = null;

async function limitedNow(): Promise<boolean> {
  if ((await syncNetwork()) !== "mainnet") return false;
  if (last && Date.now() - last.at < FRESH_MS) return last.limited;
  const limited = await teamOnly(createAdminClient());
  last = { at: Date.now(), limited };
  return limited;
}

export async function betaAccess(userId: string | null): Promise<BetaAccess> {
  try {
    if (!(await limitedNow())) return OPEN;
    if (!userId) return { limited: true, allowed: false };
    return { limited: true, allowed: await hasAccess(userId) };
  } catch {
    // A page never fails over this; staking has its own check.
    return OPEN;
  }
}

/** Whether this account is in the group, whatever the network. */
export async function hasAccess(userId: string): Promise<boolean> {
  const { data, error } = await createAdminClient().from("money_team").select("user_id").eq("user_id", userId).maybeSingle();
  if (error) throw new Error(error.message);
  return Boolean(data);
}
