import { timingSafeEqual } from "node:crypto";
import { configFromEnv, handleUpdate, type TgUpdate } from "@/lib/telegram/handle";
import { holdPayout } from "@/lib/chain/hold-payout";

// Telegram calls this for every new message the Rivaly assistant can see
// (webhook). Off — a plain 404 — until TELEGRAM_BOT_TOKEN and
// TELEGRAM_BOT_USERNAME are set. Telegram proves it's really Telegram by
// echoing TELEGRAM_WEBHOOK_SECRET in a header, set once with setWebhook.
export const maxDuration = 60;

function secretMatches(got: string | null, want: string): boolean {
  if (!got) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  const cfg = configFromEnv();
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!cfg || !secret) return new Response("Not found", { status: 404 });
  if (!secretMatches(request.headers.get("x-telegram-bot-api-secret-token"), secret)) {
    return new Response("Unauthorized", { status: 401 });
  }

  const update = (await request.json().catch(() => null)) as TgUpdate | null;
  if (update) {
    try {
      await handleUpdate(cfg, update, {
        hold: async (roomId, by) => {
          const r = await holdPayout(roomId, { adminId: null, via: "telegram", label: `Telegram ${by}`, reason: "Held from the result alert" });
          return r.ok ? `${r.message}\nHeld by ${by}.` : `Not held. ${r.error}`;
        },
      });
    } catch (e) {
      // Still answer 200: a failing update would otherwise be redelivered
      // over and over and hold up every message behind it.
      console.error("[telegram]", e instanceof Error ? e.message : e);
    }
  }
  return Response.json({ ok: true });
}
