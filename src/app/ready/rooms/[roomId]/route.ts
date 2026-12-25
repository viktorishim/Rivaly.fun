import { readyPage } from "@/lib/ready-page";
import { ROOM_UUID_RE } from "@/lib/supabase/room-mapper";

// A room, as every signed-out visitor sees it (lib/ready-page.ts).
export async function GET(request: Request, { params }: { params: Promise<{ roomId: string }> }) {
  const { roomId } = await params;
  if (!ROOM_UUID_RE.test(roomId)) return new Response("Not found", { status: 404 });
  return readyPage(request, `/rooms/${roomId.toLowerCase()}`);
}
