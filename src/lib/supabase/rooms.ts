import { cache } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { publicRead } from "@/lib/supabase/public-read";
import { viewerId, viewerUnchecked } from "@/lib/supabase/viewer";
import { allowance } from "@/lib/allowance";
import type { Room } from "@/lib/types";
import {
  mapRoomRow,
  ROOM_COLUMNS,
  ROOM_UUID_RE,
  type RoomRow,
  type RoomWithTotals,
} from "@/lib/supabase/room-mapper";

export type { RoomWithTotals };
export { splitPctFromTotals } from "@/lib/supabase/room-mapper";

async function readRoom(db: SupabaseClient, id: string): Promise<RoomWithTotals | null> {
  const { data, error } = await db.from("rooms").select(`${ROOM_COLUMNS}, founders`).eq("id", id).maybeSingle();
  // "Couldn't read it" isn't "not found"; an id that isn't one (22P02) is.
  if (error && error.code !== "22P02") throw new Error(error.message);
  return data ? mapRoomRow(data as RoomRow) : null;
}

const sharedRoom = publicRead("room", readRoom, { of: "room" });

// Memoised per request: a page and its metadata ask for the same row once.
// Signed-out visitors share a copy a few seconds old, and it can only be a
// public room; people with an account read it live, under their own access.
export const getRoomById = cache(async function getRoomById(id: string): Promise<RoomWithTotals | undefined> {
  if (!ROOM_UUID_RE.test(id)) return undefined;

  const key = id.toLowerCase();
  if (!(await viewerId())) {
    const room = await sharedRoom(key);
    // A member whose session couldn't be checked still gets their private room, under their own access.
    if (room || !(await viewerUnchecked())) return room ?? undefined;
  }
  return (await readRoom(await createClient(), key)) ?? undefined;
});

const codeLookups = allowance(20, 10_000);

/** A room opened by its invite code — works for private rooms the viewer isn't in yet. Never shared between visitors; signed out, only so many are looked up at a time. */
export const getRoomByInviteCode = cache(async function getRoomByInviteCode(code: string): Promise<RoomWithTotals | undefined> {
  if (code.length > 64) return undefined;
  if (!(await viewerId()) && !codeLookups()) throw new Error("too many invite codes asked for at once");
  const supabase = await createClient();
  const { data } = await supabase.rpc("room_by_invite_code", { p_code: code });
  const row = (data as RoomRow[] | null)?.[0];
  return row ? mapRoomRow(row) : undefined;
});

/** Real rooms created by this user (mock creators stay on roomsByCreator() in mock-data.ts). */
export async function realRoomsByCreator(userId: string): Promise<Room[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("money_rooms")
    .select(ROOM_COLUMNS)
    .eq("creator_id", userId)
    .order("created_at", { ascending: false });
  return (data ?? []).map((row) => mapRoomRow(row as RoomRow));
}
