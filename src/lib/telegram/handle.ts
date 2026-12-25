// Carries out what decide() chose for one Telegram update: reply, delete,
// forward to the admin chat, or post an admin's reply back in the group.
// Called from /api/telegram, which Telegram calls for every new message.

import { decide, type ForwardKind } from "./decide.ts";
import { forwardText, targetFromForward, type Origin } from "./forward.ts";
import { TOKEN } from "../token.ts";
import { ADMIN_COMMANDS, MEMBER_COMMANDS, WELCOME_BUTTONS, replies, welcomeText } from "./replies.ts";

type TgUser = { id: number; is_bot: boolean; first_name: string; username?: string };
type TgChat = { id: number; type: "private" | "group" | "supergroup" | "channel"; title?: string };
type TgMessage = {
  message_id: number;
  message_thread_id?: number;
  is_topic_message?: boolean;
  from?: TgUser;
  sender_chat?: { id: number };
  chat: TgChat;
  text?: string;
  caption?: string;
  entities?: { type: string; url?: string }[];
  caption_entities?: { type: string; url?: string }[];
  reply_to_message?: TgMessage;
  new_chat_members?: TgUser[];
};
/** A tap on a button under one of the bot's messages. */
type TgCallback = { id: string; from: TgUser; data?: string; message?: TgMessage };
export type TgUpdate = { update_id: number; message?: TgMessage; callback_query?: TgCallback };

/** What the alert buttons do, given by the caller (api/telegram): holds one room's payout. */
export type BotHooks = { hold?: (roomId: string, by: string) => Promise<string> };

export type BotConfig = {
  token: string;
  /** Lowercase, without "@". */
  username: string;
  adminChatId: string;
  officialCa: string;
  watchNames: string[];
  /** Link guard window (ms since epoch): links from members are removed while it's open. */
  linkGuardFrom: number | null;
  linkGuardUntil: number | null;
};

/** True while the link guard's window is open. Both ends must be set, so it's off by default. */
export function linkGuardOn(cfg: Pick<BotConfig, "linkGuardFrom" | "linkGuardUntil">, now = Date.now()): boolean {
  return cfg.linkGuardFrom != null && cfg.linkGuardUntil != null && now >= cfg.linkGuardFrom && now < cfg.linkGuardUntil;
}

function time(v: string | undefined): number | null {
  const t = v?.trim() ? Date.parse(v.trim()) : NaN;
  return Number.isFinite(t) ? t : null;
}

export function configFromEnv(): BotConfig | null {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const username = process.env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, "").toLowerCase();
  if (!token || !username) return null;
  return {
    token,
    username,
    adminChatId: process.env.TELEGRAM_ADMIN_CHAT_ID?.trim() ?? "",
    officialCa: process.env.TELEGRAM_OFFICIAL_CA?.trim() || (TOKEN.address ?? ""),
    watchNames: (process.env.TELEGRAM_WATCH_NAMES ?? "")
      .split(",")
      .map((n) => n.trim().replace(/^@/, "").toLowerCase())
      .filter(Boolean),
    // ISO times with a zone, e.g. 2026-12-18T14:00:00+01:00
    linkGuardFrom: time(process.env.TELEGRAM_LINK_GUARD_FROM),
    linkGuardUntil: time(process.env.TELEGRAM_LINK_GUARD_UNTIL),
  };
}

export async function callTelegram(cfg: BotConfig, method: string, body: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`https://api.telegram.org/bot${cfg.token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8_000),
  });
  const data = (await res.json().catch(() => null)) as { ok?: boolean; result?: unknown; description?: string } | null;
  // Never log the URL: it contains the token.
  if (!data?.ok) throw new Error(`telegram ${method} failed: ${data?.description ?? res.status}`);
  return data.result;
}

const call = callTelegram;

const QUIET = { link_preview_options: { is_disabled: true } };

function replyTo(cfg: BotConfig, msg: TgMessage, text: string) {
  return call(cfg, "sendMessage", {
    chat_id: msg.chat.id,
    text,
    message_thread_id: msg.is_topic_message ? msg.message_thread_id : undefined,
    reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
    ...QUIET,
  });
}

function senderName(msg: TgMessage): string {
  const u = msg.from;
  if (!u) return "someone";
  return u.username ? `@${u.username}` : `${u.first_name} (id ${u.id})`;
}

async function forward(cfg: BotConfig, kind: ForwardKind, msg: TgMessage, text: string) {
  if (!cfg.adminChatId) return;
  const origin: Origin = {
    chatId: msg.chat.id,
    messageId: msg.message_id,
    threadId: msg.is_topic_message ? msg.message_thread_id : undefined,
    isPrivate: msg.chat.type === "private",
    sender: senderName(msg),
  };
  await call(cfg, "sendMessage", { chat_id: cfg.adminChatId, text: forwardText(kind, origin, text), ...QUIET });
}

async function isGroupAdmin(cfg: BotConfig, msg: TgMessage): Promise<boolean> {
  // Posting "as the group" is something only admins can do.
  if (msg.sender_chat?.id === msg.chat.id) return true;
  if (!msg.from) return false;
  try {
    const m = (await call(cfg, "getChatMember", { chat_id: msg.chat.id, user_id: msg.from.id })) as { status?: string };
    return m.status === "administrator" || m.status === "creator";
  } catch {
    return false; // when unsure, guard
  }
}

// Unprompted answers on one topic, at most once per chat per few minutes, so
// three people asking "wen token" don't get three copies. Best effort: it
// lives in the warm serverless instance, and that's enough for this.
const AUTO_GAP_MS = 3 * 60_000;
const lastAuto = new Map<string, number>();
function allowAuto(chatId: number, topic: string): boolean {
  const key = `${chatId}:${topic}`;
  const now = Date.now();
  if (now - (lastAuto.get(key) ?? 0) < AUTO_GAP_MS) return false;
  lastAuto.set(key, now);
  return true;
}

// Ref talks only in groups, so the "/" menu exists only there.
async function setup(cfg: BotConfig) {
  await call(cfg, "deleteMyCommands", { scope: { type: "default" } });
  await call(cfg, "deleteMyCommands", { scope: { type: "all_private_chats" } });
  await call(cfg, "setMyCommands", { commands: MEMBER_COMMANDS, scope: { type: "all_group_chats" } });
  if (cfg.adminChatId) {
    await call(cfg, "setMyCommands", { commands: ADMIN_COMMANDS, scope: { type: "chat", chat_id: cfg.adminChatId } });
  }
  await allowButtons(cfg);
}

// Telegram only reports button taps if the webhook was set to receive them.
async function allowButtons(cfg: BotConfig) {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  const info = (await call(cfg, "getWebhookInfo", {})) as { url?: string; allowed_updates?: string[] };
  if (!secret || !info.url || !info.allowed_updates?.length || info.allowed_updates.includes("callback_query")) return;
  await call(cfg, "setWebhook", { url: info.url, secret_token: secret, allowed_updates: [...info.allowed_updates, "callback_query"] });
}

// The buttons under a result alert (result-alert.ts): only in the private
// admin chat, and a hold asks once more before it's sent, so a stray tap
// doesn't keep winners waiting.
export const holdButton = (roomId: string) => ({ text: "✋ Wrong score? Hold payout", callback_data: `hold:${roomId}` });
const ROOM_BUTTON = /^(hold|holdyes|holdno):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

async function handleButton(cfg: BotConfig, tap: TgCallback, hooks: BotHooks) {
  const msg = tap.message;
  const answer = (text?: string) => call(cfg, "answerCallbackQuery", { callback_query_id: tap.id, text }).catch(() => {});
  if (!msg || !cfg.adminChatId || String(msg.chat.id) !== cfg.adminChatId || tap.from.is_bot) return void (await answer());
  if (tap.data === "holdtest") return void (await answer("It works. Nothing was held."));
  const m = ROOM_BUTTON.exec(tap.data ?? "");
  if (!m) return void (await answer());
  const [, what, roomId] = m;
  const buttons = (inline_keyboard: unknown[]) =>
    call(cfg, "editMessageReplyMarkup", { chat_id: msg.chat.id, message_id: msg.message_id, reply_markup: { inline_keyboard } }).catch(() => {});
  if (what === "hold") {
    await answer();
    await buttons([[{ text: "Yes, the score is wrong: hold it", callback_data: `holdyes:${roomId}` }], [{ text: "No, pay as normal", callback_data: `holdno:${roomId}` }]]);
    return;
  }
  if (what === "holdno") {
    await answer("Not held. Winners are paid as normal.");
    await buttons([[holdButton(roomId)]]);
    return;
  }
  await answer("Holding…");
  const by = tap.from.username ? `@${tap.from.username}` : tap.from.first_name;
  const said = hooks.hold ? await hooks.hold(roomId, by).catch((e) => `Not held: ${e instanceof Error ? e.message : "something went wrong"}`) : "Not held: this isn't set up.";
  await call(cfg, "sendMessage", { chat_id: msg.chat.id, text: said, reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true }, ...QUIET });
  await buttons([[holdButton(roomId)]]);
}

// The latest welcome per chat. Ref deletes the previous one whenever it
// greets someone new, so the group shows one welcome, not a wall of them;
// people who joined within the last minute are greeted together. Best
// effort: it lives in the warm serverless instance.
const WELCOME_MERGE_MS = 60_000;
// A welcome comes down once it's this old. Ref has no timer, so it's checked
// whenever anything else happens in the chat: in a busy group that's on
// time, in a quiet one nobody is there to see it linger.
const WELCOME_TTL_MS = 20 * 60_000;

async function clearOldWelcome(cfg: BotConfig, chatId: number) {
  const prev = lastWelcome.get(chatId);
  if (!prev || Date.now() - prev.at < WELCOME_TTL_MS) return;
  lastWelcome.delete(chatId);
  await call(cfg, "deleteMessage", { chat_id: chatId, message_id: prev.messageId }).catch(() => {});
}
const lastWelcome = new Map<number, { messageId: number; names: string[]; at: number }>();

async function welcome(cfg: BotConfig, msg: TgMessage) {
  const joined = (msg.new_chat_members ?? []).filter((u) => !u.is_bot).map((u) => u.first_name.trim() || "friend");
  if (joined.length === 0) return;
  const prev = lastWelcome.get(msg.chat.id);
  const recent = prev && Date.now() - prev.at < WELCOME_MERGE_MS;
  const names = recent ? [...prev.names, ...joined] : joined;
  if (prev) await call(cfg, "deleteMessage", { chat_id: msg.chat.id, message_id: prev.messageId }).catch(() => {});
  const sent = (await call(cfg, "sendMessage", {
    chat_id: msg.chat.id,
    text: welcomeText(names),
    reply_markup: WELCOME_BUTTONS,
    ...QUIET,
  })) as { message_id: number };
  lastWelcome.set(msg.chat.id, { messageId: sent.message_id, names, at: Date.now() });
}

export async function handleUpdate(cfg: BotConfig, update: TgUpdate, hooks: BotHooks = {}): Promise<void> {
  if (update.callback_query) return handleButton(cfg, update.callback_query, hooks);
  const msg = update.message;
  if (!msg || msg.from?.is_bot) return;
  // Ref only talks in groups: private messages and channels get nothing.
  if (msg.chat.type === "channel" || msg.chat.type === "private") return;
  const isAdminChat = !!cfg.adminChatId && String(msg.chat.id) === cfg.adminChatId;

  if (msg.new_chat_members?.length) {
    if (!isAdminChat) await welcome(cfg, msg);
    return;
  }
  await clearOldWelcome(cfg, msg.chat.id);

  const text = msg.text ?? msg.caption ?? "";

  // An admin replying to one of the bot's forwards: post it where it came from.
  const parent = msg.reply_to_message;
  if (isAdminChat && parent?.from?.username?.toLowerCase() === cfg.username && !text.startsWith("/")) {
    const target = targetFromForward(parent.text ?? "");
    if (!target) return;
    await call(cfg, "copyMessage", {
      chat_id: target.chatId,
      from_chat_id: msg.chat.id,
      message_id: msg.message_id,
      message_thread_id: target.threadId,
      reply_parameters: { message_id: target.messageId, allow_sending_without_reply: true },
    });
    await call(cfg, "setMessageReaction", {
      chat_id: msg.chat.id,
      message_id: msg.message_id,
      reaction: [{ type: "emoji", emoji: "👍" }],
    }).catch(() => {});
    return;
  }

  const d = decide({
    text,
    isPrivate: false, // private chats never get this far
    isAdminChat,
    botUsername: cfg.username,
    repliedToBot: parent?.from?.username?.toLowerCase() === cfg.username,
    watchNames: cfg.watchNames,
    flags: { officialCa: cfg.officialCa },
    linkGuard: linkGuardOn(cfg),
    linkTargets: [...(msg.entities ?? []), ...(msg.caption_entities ?? [])].flatMap((e) => (e.type === "text_link" && e.url ? [e.url] : [])),
  });

  if (d.special === "whoami") {
    // Only where it's useful: in the admin chat, or before one is set.
    if (isAdminChat || !cfg.adminChatId) {
      await replyTo(cfg, msg, `This chat's id: ${msg.chat.id}`);
    }
    return;
  }
  if (d.special === "setup") {
    await setup(cfg);
    await replyTo(cfg, msg, "Command menus updated.");
    return;
  }

  if (d.guard) {
    if (await isGroupAdmin(cfg, msg)) return;
    await call(cfg, "deleteMessage", { chat_id: msg.chat.id, message_id: msg.message_id }).catch(() => {});
    await call(cfg, "sendMessage", {
      chat_id: msg.chat.id,
      text: d.guardReason === "link" ? replies.linkNotice : replies.guardNotice,
      message_thread_id: msg.is_topic_message ? msg.message_thread_id : undefined,
      ...QUIET,
    });
    await forward(cfg, d.guardReason === "link" ? "removedLink" : "removed", msg, text);
    return;
  }

  const sendReply = d.reply && (!d.autoTopic || allowAuto(msg.chat.id, d.autoTopic));
  await Promise.all([
    sendReply ? replyTo(cfg, msg, d.reply!) : null,
    d.forward ? forward(cfg, d.forward, msg, text) : null,
  ]);
}
