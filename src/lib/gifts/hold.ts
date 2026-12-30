// Server-only. What a free stake means for the wallet it is in: nothing else may
// leave during the few seconds it takes to land in the room, and if that stake
// didn't go through, the free stake stays a free stake until it ends.

import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

export const GIFTS_FLAG = "stake_gifts";
/** Never held longer than this, whatever goes wrong: it's their wallet. */
const LONGEST_MS = 10 * 60_000;

export const GIFT_HOLD = "Your free stake is being placed. Try again in a minute.";

/**
 * Why `amountCents` can't leave this wallet for anything but the free stake, or
 * null when it can. `balance` is only read when there is something to protect.
 * If the free stake can't be looked up, their money moves as normal.
 */
export async function giftHold(admin: Admin, userId: string, amountCents: number, balance: () => Promise<number>): Promise<string | null> {
  try {
    const { data } = await admin.from("stake_gifts").select("cents, status, expires_at, updated_at").eq("user_id", userId).in("status", ["using", "funded", "returned"]);
    const rows = (data ?? []) as { cents: number; status: string; expires_at: string; updated_at: string }[];
    const now = Date.now();
    if (rows.some((g) => g.status !== "returned" && +new Date(g.updated_at) > now - LONGEST_MS)) return GIFT_HOLD;

    const kept = rows.filter((g) => g.status === "returned" && +new Date(g.expires_at) > now);
    const cents = kept.reduce((sum, g) => sum + Number(g.cents), 0);
    if (cents === 0) return null;
    const { data: flag } = await admin.from("feature_flags").select("enabled").eq("key", GIFTS_FLAG).maybeSingle();
    if ((flag as { enabled?: boolean } | null)?.enabled !== true) return null; // it can't be used now, so it isn't kept
    if ((await balance()) - amountCents >= cents) return null;
    const ends = new Date(kept[0].expires_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
    return `$${(cents / 100).toFixed(2)} of your balance is a free stake. Until ${ends} it can only be staked in a founders room.`;
  } catch {
    return null;
  }
}

/** A free stake needs someone to play against: money already on the other side. */
export function hasRival(room: { yes_total_cents?: unknown; no_total_cents?: unknown }, side: string): boolean {
  return Number((side === "yes" ? room.no_total_cents : room.yes_total_cents) ?? 0) > 0;
}
