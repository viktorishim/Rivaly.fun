import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { publicRead } from "@/lib/supabase/public-read";
import { viewerId } from "@/lib/supabase/viewer";
import type { EntrySide } from "@/lib/types";

export interface SideFaces {
  count: number;
  /** The first four people to join this side, earliest first. */
  first: { name: string; avatarUrl: string | null }[];
}

/** How many people are on each side of a room, and who got there first. */
export async function getSideFaces(roomId: string): Promise<Record<EntrySide, SideFaces>> {
  if (await viewerId()) return readSideFaces(await createClient(), roomId);
  return (await shared(roomId.toLowerCase())) ?? { yes: { count: 0, first: [] }, no: { count: 0, first: [] } };
}

const shared = publicRead("side-faces", readSideFaces, { of: "room", maxAgeMs: 15_000 });

async function readSideFaces(db: SupabaseClient, roomId: string): Promise<Record<EntrySide, SideFaces>> {
  const read = async (side: EntrySide): Promise<SideFaces> => {
    const { data, count, error } = await db
      .from("entries")
      .select("profile:profiles(username, avatar_url)", { count: "exact" })
      .eq("room_id", roomId)
      .eq("side", side)
      .order("created_at", { ascending: true })
      .limit(4);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as unknown as { profile: { username: string; avatar_url: string | null } | null }[];
    return { count: count ?? rows.length, first: rows.map((r) => ({ name: r.profile?.username || "Rival", avatarUrl: r.profile?.avatar_url ?? null })) };
  };
  const [yes, no] = await Promise.all([read("yes"), read("no")]);
  return { yes, no };
}
