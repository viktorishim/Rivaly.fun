import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { failedStakeMessage, type StakeOutcome } from "@/lib/escrow/stake-outcome";

// What became of a stake you sent. The app asks this when the connection drops
// while a stake is on its way (lib/escrow/use-stake.ts). Your own stakes only.

const answer = (body: StakeOutcome | { error: string }, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return answer({ error: "not found" }, 404);
  const {
    data: { user },
  } = await (await createClient()).auth.getUser();
  if (!user) return answer({ error: "sign in" }, 401);

  const admin = createAdminClient();
  const { data: intent, error } = await admin
    .from("stake_intents")
    .select("status, error, kind, amount_cents, room_id, tx_signature")
    .eq("id", id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (error) return answer({ error: "try again" }, 503);
  if (!intent) return answer({ error: "not found" }, 404);

  if (intent.status === "completed" && intent.room_id) {
    const { data: room, error: roomError } = await admin.from("rooms").select("invite_code").eq("id", intent.room_id).maybeSingle();
    if (roomError) return answer({ error: "try again" }, 503);
    return answer({ state: "done", roomId: intent.room_id as string, inviteCode: (room?.invite_code as string | null) ?? null, signature: (intent.tx_signature as string | null) ?? "" });
  }
  if (intent.status === "prepared") return answer({ state: "unsent" });
  if (intent.status === "failed" || intent.status === "expired") {
    return answer({ state: "failed", error: failedStakeMessage(intent.error as string | null, String(intent.kind), Number(intent.amount_cents)) });
  }
  return answer({ state: "pending" });
}
