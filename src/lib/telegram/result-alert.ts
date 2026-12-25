// Tells the team's private Telegram chat when a real-money room's result is
// posted, with a button that holds the payout if the score is wrong. Once per
// room. An alert that can't be sent never slows or stops a payout.

import { callTelegram, configFromEnv, holdButton, type BotConfig } from "./handle.ts";
import { siteUrl } from "../site.ts";

export interface ResultAlert {
  roomId: string;
  prediction: string;
  match: { home: string; away: string; homeScore: number | null; awayScore: number | null } | null;
  outcome: "yes" | "no" | "void";
  yesCents: number;
  noCents: number;
  /** When the contract pays, in seconds. */
  payableAt: number;
  /** The contract's result isn't the one the server decided. */
  mismatch?: string;
}

const usd = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

export function alertText(a: ResultAlert, nowSeconds: number): string {
  const result = a.outcome === "void" ? "everyone gets their stake back" : `${a.outcome.toUpperCase()} wins`;
  const minutes = Math.max(0, Math.round((a.payableAt - nowSeconds) / 60));
  const at = new Date(a.payableAt * 1000).toISOString().slice(11, 16);
  const score = a.match ? `${a.match.home} ${a.match.homeScore ?? "?"}–${a.match.awayScore ?? "?"} ${a.match.away}` : "Match not found";
  return [
    a.mismatch ? `⚠️ The contract has a result we didn't post: ${result}` : `Result posted: ${result}`,
    "",
    score,
    `“${a.prediction}”`,
    `Pool ${usd(a.yesCents + a.noCents)} (YES ${usd(a.yesCents)}, NO ${usd(a.noCents)})`,
    "",
    a.mismatch ? a.mismatch : `Score right? Do nothing. ${a.outcome === "void" ? "Everyone is refunded" : "Winners are paid"} at about ${at} UTC, in ${minutes} min.`,
    a.mismatch ? "Check this room now." : "Score wrong? Hold it before then. A hold delays payment to 24 hours after the result.",
  ].join("\n");
}

export const holdButtons = (roomId: string) => ({
  inline_keyboard: [[holdButton(roomId)], [{ text: "Open the room in Admin", url: siteUrl(`/admin/rooms/${roomId}`) }]],
});

/** Whether alerts can be sent at all: the bot and the private chat are set. */
export function alertsConfigured(): BotConfig | null {
  const cfg = configFromEnv();
  return cfg?.adminChatId ? cfg : null;
}

/** The parts of the Supabase admin client this uses. */
interface AlertDb {
  from(table: "result_alerts"): {
    insert(row: { room_id: string }): PromiseLike<{ error: { code?: string; message: string } | null }>;
    delete(): { eq(col: string, v: string): PromiseLike<unknown> };
  };
}

/** Sends a room's alert if nobody has yet. Never throws. */
export async function sendResultAlert(db: AlertDb, load: () => Promise<ResultAlert>, roomId: string, nowSeconds: number): Promise<"sent" | "already" | "off" | "failed"> {
  const cfg = alertsConfigured();
  if (!cfg) return "off";
  try {
    const { error } = await db.from("result_alerts").insert({ room_id: roomId });
    if (error?.code === "23505") return "already";
    if (error) throw new Error(error.message);
    try {
      const a = await load();
      await callTelegram(cfg, "sendMessage", {
        chat_id: cfg.adminChatId,
        text: alertText(a, nowSeconds),
        reply_markup: holdButtons(roomId),
        link_preview_options: { is_disabled: true },
      });
      return "sent";
    } catch (e) {
      // Not sent: let the next minute's run try again.
      await db.from("result_alerts").delete().eq("room_id", roomId);
      throw e;
    }
  } catch (e) {
    console.error(`[alerts] room ${roomId}:`, e instanceof Error ? e.message : e);
    return "failed";
  }
}

/** A harmless alert, to check the chat and its buttons before they're needed. */
export async function sendTestAlert(): Promise<void> {
  const cfg = alertsConfigured();
  if (!cfg) throw new Error("TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_USERNAME and TELEGRAM_ADMIN_CHAT_ID must be set.");
  await callTelegram(cfg, "sendMessage", {
    chat_id: cfg.adminChatId,
    text: "Test alert. Results of real-money rooms will arrive here. Tap the button to check that it works: nothing is held.",
    reply_markup: { inline_keyboard: [[{ text: "✋ Test the button", callback_data: "holdtest" }]] },
  });
}
