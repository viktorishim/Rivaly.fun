import { publicRead } from "@/lib/supabase/public-read";
import { viewerId } from "@/lib/supabase/viewer";
import { getRoomRivals, readRoomRivals, type RoomRival } from "@/lib/supabase/entries";
import { getRoomMessageLog, getRoomMessages, getRoomReactions, readRoomMessageLog, readRoomMessages, readRoomReactions } from "@/lib/supabase/messages";
import type { DisplayChatMessage, MessageReaction } from "@/lib/supabase/message-mapper";

// Everyone in a room and what they've said. People with an account read it
// live, under their own access. Signed-out visitors share one copy, read with
// no account: the database only returns chat from public rooms that let people
// watch, so a locked chat can't end up in it.

export interface RoomCrowd {
  rivals: RoomRival[];
  messages: DisplayChatMessage[];
  log: { userId: string; at: number }[];
  reactions: MessageReaction[];
}

const RIVALS = 200;
const EMPTY: RoomCrowd = { rivals: [], messages: [], log: [], reactions: [] };

const sharedCrowd = publicRead<RoomCrowd>("room-crowd", async (db, roomId) => {
  const [rivals, messages, log, reactions] = await Promise.all([readRoomRivals(db, roomId, RIVALS), readRoomMessages(db, roomId), readRoomMessageLog(db, roomId), readRoomReactions(db, roomId)]);
  return { rivals, messages, log, reactions };
}, { of: "room" });

export async function getRoomCrowd(roomId: string): Promise<RoomCrowd> {
  if (!(await viewerId())) return (await sharedCrowd(roomId.toLowerCase()).catch(() => null)) ?? EMPTY;
  const [rivals, messages, log, reactions] = await Promise.all([getRoomRivals(roomId, RIVALS), getRoomMessages(roomId), getRoomMessageLog(roomId), getRoomReactions(roomId)]);
  return { rivals, messages, log, reactions };
}
