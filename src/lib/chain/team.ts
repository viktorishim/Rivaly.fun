// Server-only. Who may stake while mainnet is open to a chosen group: the team
// and everyone who entered an access code (Admin → Settings → Private beta). Only new stakes are limited: withdrawals,
// claims and payouts never are, because that money is already someone's.
// Anything that can't be read counts as "not yet".

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Network } from "./config.ts";

type Db = Pick<SupabaseClient, "from">;

/** Flags that change who can move money: only their own owner actions may touch them. */
export const MONEY_FLAGS = ["money_paused", "money_team_only"] as const;
export const isMoneyFlag = (key: string): boolean => (MONEY_FLAGS as readonly string[]).includes(key);

export const NOT_IN_TEAM = "Rivaly is in private beta. Enter an access code to stake.";
const TRY_AGAIN = "Payments are unavailable for a moment. Try again soon.";

/** Whether staking on mainnet is limited to the group. A missing row counts as limited. */
export async function teamOnly(db: Db): Promise<boolean> {
  const { data, error } = await db.from("feature_flags").select("enabled").eq("key", "money_team_only").maybeSingle();
  if (error || !data) return true;
  return (data as { enabled: boolean }).enabled !== false;
}

/** An error to show when this account can't stake on `network` yet, or null. */
export async function stakeBlockedFor(db: Db, network: Network | "unknown", userId: string): Promise<string | null> {
  if (network === "testnet") return null;
  if (network !== "mainnet") return TRY_AGAIN;
  if (!(await teamOnly(db))) return null;
  const { data, error } = await db.from("money_team").select("user_id").eq("user_id", userId).maybeSingle();
  if (error) return TRY_AGAIN;
  return data ? null : NOT_IN_TEAM;
}
