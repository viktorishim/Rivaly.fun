"use server";

import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { syncNetwork } from "@/lib/chain/network";
import { activeGift } from "@/lib/gifts/gifts";
import { hasRival } from "@/lib/gifts/hold";
import type { GiftRoom, MyGift } from "@/lib/gifts/store";

// The signed-in person's own free stake, and the rooms it works in. Always
// about whoever is asking: nobody's gift can be looked up by someone else.

async function me(): Promise<string | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}

export async function myGift(): Promise<MyGift | null> {
  const userId = await me();
  if (!userId || (await syncNetwork()) === "unknown") return null;
  const admin = createAdminClient();
  const gift = await activeGift(admin, userId);
  if (!gift) return null;

  const { data: roomRows } = await admin
    .from("rooms")
    .select("id, match_id, prediction, participant_count, pool_total_cents, yes_total_cents, no_total_cents")
    .eq("founders", true)
    .eq("status", "open")
    .eq("visibility", "public")
    .limit(12);
  const rows = (roomRows ?? []) as { id: string; match_id: string; prediction: string; participant_count: number; pool_total_cents: number; yes_total_cents: number; no_total_cents: number }[];
  const [{ data: matches }, { data: mine }] = rows.length
    ? await Promise.all([
        admin.from("matches").select("id, home_team, away_team, kickoff_at").in("id", rows.map((r) => r.match_id)).eq("status", "scheduled"),
        admin.from("entries").select("room_id").eq("user_id", userId).in("room_id", rows.map((r) => r.id)),
      ])
    : [{ data: [] }, { data: [] }];
  const byId = new Map(((matches ?? []) as { id: string; home_team: string; away_team: string; kickoff_at: string }[]).map((m) => [String(m.id), m]));
  const joined = new Set(((mine ?? []) as { room_id: string }[]).map((e) => e.room_id));
  // Only rooms they can still use it in: stakes close a minute before kick-off, and one stake per room.
  const cutoff = Date.now() + 60_000;
  const rooms: GiftRoom[] = rows
    .flatMap((r) => {
      const m = byId.get(String(r.match_id));
      if (!m || joined.has(r.id) || +new Date(m.kickoff_at) <= cutoff) return [];
      // It goes against someone, so with one side empty it can only go there.
      const [yes, no] = [hasRival(r, "yes"), hasRival(r, "no")];
      if (!yes && !no) return [];
      return [{ side: yes && no ? null : yes ? ("yes" as const) : ("no" as const), id: r.id, claim: r.prediction, home: m.home_team, away: m.away_team, kickoffAt: m.kickoff_at, people: r.participant_count, poolCents: Number(r.pool_total_cents) }];
    })
    .sort((a, b) => a.kickoffAt.localeCompare(b.kickoffAt));
  return { cents: gift.cents, expiresAt: gift.expiresAt, opened: gift.opened, inWallet: gift.inWallet, rooms };
}

/** Remembers that they've opened it, so it doesn't open by itself again on any device. */
export async function markGiftOpened(): Promise<void> {
  const userId = await me();
  if (!userId) return;
  await createAdminClient().from("stake_gifts").update({ opened_at: new Date().toISOString() }).eq("user_id", userId).in("status", ["ready", "returned"]).is("opened_at", null);
}
