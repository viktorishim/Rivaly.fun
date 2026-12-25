import { allowance } from "@/lib/allowance";
import { publicClient } from "@/lib/supabase/public";

// Finds the room an invite code opens, for someone who isn't signed in yet.
// Only the room's id comes back, and nothing is kept.

const allowed = allowance(20, 10_000);
const HEADERS = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
  const code = typeof body?.code === "string" ? body.code.trim().toUpperCase() : "";
  if (!/^[A-Z0-9-]{4,32}$/.test(code)) return Response.json({ id: null }, { headers: HEADERS });
  const db = publicClient();
  if (!db || !allowed()) return Response.json({ error: "try again" }, { status: 503, headers: HEADERS });
  const { data, error } = await db.rpc("room_by_invite_code", { p_code: code });
  if (error) return Response.json({ error: "try again" }, { status: 503, headers: HEADERS });
  return Response.json({ id: (data as { id: string }[] | null)?.[0]?.id ?? null }, { headers: HEADERS });
}
