import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { handleUpdate, type BotConfig, type TgUpdate } from "./handle.ts";
import { replies } from "./replies.ts";

// Fake Telegram: record every call, answer like the real API.
let calls: { method: string; body: Record<string, unknown> }[] = [];
let memberStatus = "member";
beforeEach(() => {
  calls = [];
  memberStatus = "member";
  globalThis.fetch = (async (url: string, init: { body: string }) => {
    const method = String(url).split("/").pop()!;
    calls.push({ method, body: JSON.parse(init.body) });
    const result =
      method === "getChatMember" ? { status: memberStatus } : method === "sendMessage" ? { message_id: 1000 + calls.length } : true;
    return new Response(JSON.stringify({ ok: true, result }));
  }) as typeof fetch;
});

const cfg: BotConfig = {
  token: "TEST",
  username: "rivalyassistantbot",
  adminChatId: "-100555",
  officialCa: "",
  mainnetLive: false,
  watchNames: [],
  linkGuardFrom: null,
  linkGuardUntil: null,
};
const GROUP = { id: -100777, type: "supergroup" as const };
const ada = { id: 1, is_bot: false, first_name: "Ada", username: "ada" };
let n = 0;
const msg = (text: string, over: Record<string, unknown> = {}): TgUpdate => ({
  update_id: ++n,
  message: { message_id: n, chat: GROUP, from: ada, text, is_topic_message: true, message_thread_id: 4, ...over },
});

test("a question in a topic is answered in that topic", async () => {
  await handleUpdate(cfg, msg("how do fees work?"));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "sendMessage");
  assert.equal(calls[0].body.text, replies.fees);
  assert.equal(calls[0].body.message_thread_id, 4);
});

test("the same unprompted answer isn't repeated within minutes", async () => {
  await handleUpdate(cfg, msg("wen mainnet?", { chat: { id: -100888, type: "supergroup" } }));
  await handleUpdate(cfg, msg("when mainnet??", { chat: { id: -100888, type: "supergroup" } }));
  assert.equal(calls.filter((c) => c.method === "sendMessage").length, 1);
});

test("an unofficial address from a member is deleted, noticed and forwarded", async () => {
  await handleUpdate(cfg, msg("ape 0x1234567890123456789012345678901234567890"));
  assert.deepEqual(calls.map((c) => c.method), ["getChatMember", "deleteMessage", "sendMessage", "sendMessage"]);
  assert.equal(calls[3].body.chat_id, "-100555");
  assert.match(String(calls[3].body.text), /^Removed: unofficial address · @ada/);
});

test("an admin's address is left alone", async () => {
  memberStatus = "administrator";
  await handleUpdate(cfg, msg("0x1234567890123456789012345678901234567890"));
  assert.deepEqual(calls.map((c) => c.method), ["getChatMember"]);
});

test("lost funds: reply in the group and an urgent forward", async () => {
  await handleUpdate(cfg, msg("I lost my money, help"));
  const forward = calls.find((c) => c.body.chat_id === "-100555");
  assert.match(String(forward?.body.text), /^Lost funds: needs a reply · @ada/);
  assert.match(String(forward?.body.text), /t\.me\/c\/777\/4\/\d+/);
});

test("an admin's reply to a forward is posted under the original message", async () => {
  const forwardText = "Question for the team · @ada\n\nwho made the logo?\n\nhttps://t.me/c/777/4/42\nReply to this message to answer.";
  await handleUpdate(cfg, {
    update_id: 999,
    message: {
      message_id: 500,
      chat: { id: -100555, type: "supergroup" },
      from: { id: 9, is_bot: false, first_name: "Founder" },
      text: "Our designer did!",
      reply_to_message: { message_id: 400, chat: { id: -100555, type: "supergroup" }, from: { id: 2, is_bot: true, first_name: "Rivaly", username: "RivalyAssistantBot" }, text: forwardText },
    },
  });
  assert.equal(calls[0].method, "copyMessage");
  assert.deepEqual(
    { chat: calls[0].body.chat_id, thread: calls[0].body.message_thread_id, reply: (calls[0].body.reply_parameters as { message_id: number }).message_id },
    { chat: -100777, thread: 4, reply: 42 },
  );
});

test("other bots and channels are ignored", async () => {
  await handleUpdate(cfg, msg("wen token?", { from: { id: 3, is_bot: true, first_name: "Rose" } }));
  assert.equal(calls.length, 0);
});

test("/whoami isn't answered in the public group once the admin chat is set", async () => {
  await handleUpdate(cfg, msg("/whoami"));
  assert.equal(calls.length, 0);
});

test("private messages get nothing: Ref only talks in groups", async () => {
  await handleUpdate(cfg, msg("how do fees work?", { chat: { id: 42, type: "private" } }));
  await handleUpdate(cfg, msg("/start", { chat: { id: 42, type: "private" } }));
  assert.equal(calls.length, 0);
});

const join = (chatId: number, ...names: string[]): TgUpdate => ({
  update_id: ++n,
  message: {
    message_id: n,
    chat: { id: chatId, type: "supergroup" },
    from: ada,
    new_chat_members: names.map((first_name, i) => ({ id: 100 + i, is_bot: first_name === "SomeBot", first_name })),
  },
});

test("a newcomer gets a personal welcome with link buttons", async () => {
  await handleUpdate(cfg, join(-100901, "Ada"));
  assert.equal(calls.length, 1);
  assert.match(String(calls[0].body.text), /^Welcome to Rivaly, Ada\./);
  const kb = (calls[0].body.reply_markup as { inline_keyboard: { text: string; url: string }[][] }).inline_keyboard.flat();
  assert.deepEqual(kb.map((b) => b.text), ["Open Rivaly", "How it works", "Follow on X"]);
});

test("joins within a minute share one welcome, and the old one is removed", async () => {
  await handleUpdate(cfg, join(-100902, "Ada"));
  await handleUpdate(cfg, join(-100902, "Tom", "Musa"));
  assert.deepEqual(calls.map((c) => c.method), ["sendMessage", "deleteMessage", "sendMessage"]);
  assert.equal(calls[1].body.message_id, 1001); // the first welcome's id, as the fake returned it
  assert.match(String(calls[2].body.text), /^Welcome to Rivaly, Ada, Tom and Musa\./);
});

test("bots joining aren't welcomed, and the admin chat gets no welcomes", async () => {
  await handleUpdate(cfg, join(-100903, "SomeBot"));
  await handleUpdate(cfg, join(-100555, "Founder"));
  assert.equal(calls.length, 0);
});

test("a welcome comes down on the next message once it's 20 minutes old", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  await handleUpdate(cfg, join(-100904, "Ada"));
  const welcomeId = 1001;
  t.mock.timers.tick(19 * 60_000);
  await handleUpdate(cfg, msg("what a goal", { chat: { id: -100904, type: "supergroup" } }));
  assert.equal(calls.filter((c) => c.method === "deleteMessage").length, 0, "still up at 19 minutes");
  t.mock.timers.tick(2 * 60_000);
  await handleUpdate(cfg, msg("lol", { chat: { id: -100904, type: "supergroup" } }));
  const del = calls.filter((c) => c.method === "deleteMessage");
  assert.equal(del.length, 1);
  assert.equal(del[0].body.message_id, welcomeId);
  // and only once
  await handleUpdate(cfg, msg("again", { chat: { id: -100904, type: "supergroup" } }));
  assert.equal(calls.filter((c) => c.method === "deleteMessage").length, 1);
});

test("during the link guard window a member's link is deleted, an admin's isn't, and our own links stay", async () => {
  const on = { ...cfg, linkGuardFrom: Date.now() - 60_000, linkGuardUntil: Date.now() + 60_000 };
  calls.length = 0;
  await handleUpdate(on, msg("free tokens at claim-rivaly.xyz"));
  assert.deepEqual(calls.map((c) => c.method), ["getChatMember", "deleteMessage", "sendMessage", "sendMessage"]);
  assert.match(String(calls[2].body.text), /removed a message with a link/);
  assert.match(String(calls[3].body.text), /^Removed: link · @ada/);
  calls.length = 0;
  await handleUpdate(on, msg("join here", { entities: [{ type: "text_link", url: "https://evil.example.com" }] }));
  assert.ok(calls.some((c) => c.method === "deleteMessage"), "hidden text links count too");
  calls.length = 0;
  await handleUpdate(on, msg("rooms are on app.rivaly.fun and rivaly.fun/token, follow x.com/Rivaly_fun"));
  assert.equal(calls.filter((c) => c.method === "deleteMessage").length, 0);
});

test("outside the window links are left alone", async () => {
  const past = { ...cfg, linkGuardFrom: Date.now() - 120_000, linkGuardUntil: Date.now() - 60_000 };
  calls.length = 0;
  await handleUpdate(past, msg("check out example.com"));
  assert.equal(calls.filter((c) => c.method === "deleteMessage").length, 0);
});

test("an admin's link is left alone during the window", async () => {
  const on = { ...cfg, linkGuardFrom: Date.now() - 60_000, linkGuardUntil: Date.now() + 60_000 };
  memberStatus = "administrator";
  await handleUpdate(on, msg("buy on montra.xyz/token/0xabc"));
  assert.equal(calls.filter((c) => c.method === "deleteMessage").length, 0);
});

const ROOM = "0f8fad5b-d9cb-469f-a165-70867728950e";
const tap = (data: string, chat = -100555): TgUpdate => ({
  update_id: ++n,
  callback_query: { id: "cb", from: ada, data, message: { message_id: 9, chat: { id: chat, type: "supergroup" } } },
});

test("holding a payout asks once more, then holds it and says who did", async () => {
  const held: string[] = [];
  const hooks = { hold: async (id: string, by: string) => (held.push(`${id} ${by}`), "Held.") };
  await handleUpdate(cfg, tap(`hold:${ROOM}`), hooks);
  assert.deepEqual(held, [], "the first tap only asks");
  assert.match(JSON.stringify(calls.at(-1)!.body), new RegExp(`holdyes:${ROOM}`));
  await handleUpdate(cfg, tap(`holdno:${ROOM}`), hooks);
  assert.deepEqual(held, []);
  await handleUpdate(cfg, tap(`holdyes:${ROOM}`), hooks);
  assert.deepEqual(held, [`${ROOM} @ada`]);
  assert.equal(calls.find((c) => c.method === "sendMessage")?.body.text, "Held.");
});

test("a hold that fails is said out loud", async () => {
  await handleUpdate(cfg, tap(`holdyes:${ROOM}`), { hold: async () => Promise.reject(new Error("chain down")) });
  assert.match(String(calls.find((c) => c.method === "sendMessage")?.body.text), /Not held: chain down/);
});

test("the hold button works only in the admin chat", async () => {
  const hooks = { hold: async () => assert.fail("must not hold") };
  await handleUpdate(cfg, tap(`holdyes:${ROOM}`, -100777), hooks);
  await handleUpdate({ ...cfg, adminChatId: "" }, tap(`holdyes:${ROOM}`), hooks);
  await handleUpdate(cfg, tap("holdyes:not-a-room"), hooks);
  assert.deepEqual([...new Set(calls.map((c) => c.method))], ["answerCallbackQuery"]);
});
