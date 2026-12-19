// Server-only. Holding a payout from Admin or Telegram: holdRoom (hold.ts) on
// the active network, written to the audit log.

import { recordAdminAction } from "@/lib/admin/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { chainConfig } from "./config.ts";
import { holdRoom } from "./hold.ts";
import { syncNetwork } from "./network.ts";
import { elysiumReady, queueDeps } from "./stake-flow.ts";

export async function holdPayout(
  roomId: string,
  who: { adminId: string | null; via: "password" | "account" | "telegram"; label?: string; reason: string },
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  await syncNetwork();
  const cfg = chainConfig();
  if (!cfg || !elysiumReady()) return { ok: false, error: "Elysium isn't configured." };
  const r = await holdRoom(queueDeps(createAdminClient()), cfg, roomId, Math.floor(Date.now() / 1000)).catch((e) => {
    console.error(`[hold] room ${roomId}:`, e instanceof Error ? e.message : e);
    return { ok: false as const, error: "The hold couldn't be sent. Try again now." };
  });
  if (!r.ok) return r;
  if (!r.already) await recordAdminAction({ ...who, action: "hold_payout", targetType: "room", targetId: roomId, roomId, after: { payable_at: r.payableAt } });
  const until = new Date(r.payableAt * 1000).toISOString().slice(0, 16).replace("T", " ");
  return {
    ok: true,
    message: `${r.already ? "Already on hold" : "Held"}: nobody is paid before ${until} UTC. To correct the result or release it, two owners approve it in Admin → Approvals. If nobody does, the posted result is paid then.`,
  };
}
