import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { mapMessageRow, MESSAGE_UUID_RE, type DisplayChatMessage, type MessageReaction, type MessageRow } from "@/lib/supabase/message-mapper";

const HISTORY_LIMIT = 50;

/**
 * Real rooms only (mock rooms and their seeded chat were removed). Embeds
 * the author's display_name/avatar_url in the same query (a real
 * Postgres join, not N+1 lookups) so ChatMessageRow gets everything it
 * needs without an async profile fetch per row.
 */
export async function getRoomMessages(roomId: string): Promise<DisplayChatMessage[]> {
  if (!MESSAGE_UUID_RE.test(roomId)) return [];
  return readRoomMessages(await createClient(), roomId).catch((e) => {
    console.error(`[chat] couldn't load room ${roomId}:`, e instanceof Error ? e.message : e);
    return [];
  });
}

export async function readRoomMessages(db: SupabaseClient, roomId: string): Promise<DisplayChatMessage[]> {
  // The author is named by its exact link: message_reactions also joins
  // messages to profiles, and an unqualified embed fails as ambiguous.
  const { data, error } = await db
    .from("messages")
    .select("id, room_id, user_id, body, created_at, reply_to, attachment, tip, author:profiles!messages_user_id_fkey(display_name, avatar_url)")
    .eq("room_id", roomId)
    // Newest first then reversed: a busy room opens on its latest chat, not
    // its first 50 messages.
    .order("created_at", { ascending: false })
    .limit(HISTORY_LIMIT);

  if (error) throw new Error(error.message);
  const rows = data as unknown as (MessageRow & { author: { display_name: string; avatar_url: string | null } | null })[];
  return rows.map((row) => mapMessageRow(row, row.author ?? undefined)).reverse();
}

/** Every reaction in the room (a room's chat is small; one query). */
export async function getRoomReactions(roomId: string): Promise<MessageReaction[]> {
  if (!MESSAGE_UUID_RE.test(roomId)) return [];
  return readRoomReactions(await createClient(), roomId).catch(() => []);
}

export async function readRoomReactions(db: SupabaseClient, roomId: string): Promise<MessageReaction[]> {
  const { data, error } = await db.from("message_reactions").select("message_id, user_id, emoji").eq("room_id", roomId).limit(5000);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({ messageId: r.message_id as string, userId: r.user_id as string, emoji: r.emoji as string }));
}

const LOG_LIMIT = 5000;

/** Who said something when — the whole room, for folding the stadium race (room-race.ts). */
export async function getRoomMessageLog(roomId: string): Promise<{ userId: string; at: number }[]> {
  if (!MESSAGE_UUID_RE.test(roomId)) return [];
  return readRoomMessageLog(await createClient(), roomId).catch(() => []);
}

export async function readRoomMessageLog(db: SupabaseClient, roomId: string): Promise<{ userId: string; at: number }[]> {
  const { data, error } = await db
    .from("messages")
    .select("user_id, created_at")
    .eq("room_id", roomId)
    .order("created_at", { ascending: true })
    .limit(LOG_LIMIT);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({ userId: r.user_id as string, at: +new Date(r.created_at as string) }));
}
