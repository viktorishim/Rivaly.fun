import { busyPage, readyPage } from "@/lib/ready-page";
import { isKnown } from "@/lib/supabase/known";
import { ROOM_UUID_RE } from "@/lib/supabase/room-mapper";
import { getRoomById } from "@/lib/supabase/rooms";

/** An address no room has: its page says so, and every address without a room shares it. */
const NO_ROOM = "00000000-0000-4000-8000-000000000000";

// A room, as every signed-out visitor sees it (lib/ready-page.ts).
export async function GET(request: Request, { params }: { params: Promise<{ roomId: string }> }) {
  const roomId = (await params).roomId.toLowerCase();
  if (!ROOM_UUID_RE.test(roomId)) return new Response("Not found", { status: 404 });
  if (!(await isKnown("room", roomId))) {
    let room;
    try {
      room = await getRoomById(roomId);
    } catch {
      return busyPage();
    }
    if (!room) return readyPage(request, `/rooms/${NO_ROOM}`, (html) => html.replaceAll(NO_ROOM, roomId));
  }
  return readyPage(request, `/rooms/${roomId}`);
}
