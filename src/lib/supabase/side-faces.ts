import { createClient } from "@/lib/supabase/server";
import type { EntrySide } from "@/lib/types";

export interface SideFaces {
  count: number;
  /** The first four people to join this side, earliest first. */
  first: { name: string; avatarUrl: string | null }[];
}

/** How many people are on each side of a room, and who got there first. */
export async function getSideFaces(roomId: string): Promise<Record<EntrySide, SideFaces>> {
  const supabase = await createClient();
  const read = async (side: EntrySide): Promise<SideFaces> => {
    const { data, count } = await supabase
      .from("entries")
      .select("profile:profiles(username, avatar_url)", { count: "exact" })
      .eq("room_id", roomId)
      .eq("side", side)
      .order("created_at", { ascending: true })
      .limit(4);
    const rows = (data ?? []) as unknown as { profile: { username: string; avatar_url: string | null } | null }[];
    return { count: count ?? rows.length, first: rows.map((r) => ({ name: r.profile?.username || "Rival", avatarUrl: r.profile?.avatar_url ?? null })) };
  };
  const [yes, no] = await Promise.all([read("yes"), read("no")]);
  return { yes, no };
}
