import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { alertText, sendResultAlert, type ResultAlert } from "./result-alert.ts";

const ROOM = "0f8fad5b-d9cb-469f-a165-70867728950e";
const alert: ResultAlert = {
  roomId: ROOM,
  prediction: "Arsenal to win",
  match: { home: "Arsenal", away: "Chelsea", homeScore: 2, awayScore: 1 },
  outcome: "yes",
  yesCents: 12_050,
  noCents: 4_000,
  payableAt: 1_800,
};

let sent: Record<string, unknown>[] = [];
let down = false;
let rows: Set<string>;
const db = {
  from: () => ({
    insert: async ({ room_id }: { room_id: string }) => (rows.has(room_id) ? { error: { code: "23505", message: "duplicate" } } : (rows.add(room_id), { error: null })),
    delete: () => ({ eq: async (_: string, v: string) => rows.delete(v) }),
  }),
};
beforeEach(() => {
  sent = [];
  down = false;
  rows = new Set();
  Object.assign(process.env, { TELEGRAM_BOT_TOKEN: "T", TELEGRAM_BOT_USERNAME: "bot", TELEGRAM_ADMIN_CHAT_ID: "-100555" });
  globalThis.fetch = (async (_: string, init: { body: string }) => {
    if (down) throw new Error("network");
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: {} }));
  }) as unknown as typeof fetch;
});

test("the alert has what's needed to spot a wrong result", () => {
  const t = alertText(alert, 0);
  for (const part of ["YES wins", "Arsenal 2–1 Chelsea", "Arsenal to win", "$160.50", "00:30 UTC, in 30 min"]) assert.ok(t.includes(part), part);
  assert.match(t, /Score right\? Do nothing\. Winners are paid/);
  assert.match(alertText({ ...alert, outcome: "void" }, 0), /stake back[\s\S]*Everyone is refunded/);
  assert.match(alertText({ ...alert, mismatch: "chain yes, ours no" }, 0), /we didn't post/);
});

test("each room is announced once, with its hold button", async () => {
  assert.equal(await sendResultAlert(db, async () => alert, ROOM, 0), "sent");
  assert.equal(await sendResultAlert(db, async () => alert, ROOM, 60), "already");
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(sent[0].reply_markup), new RegExp(`hold:${ROOM}`));
});

test("a failed send is tried again next time, and never throws", async () => {
  down = true;
  assert.equal(await sendResultAlert(db, async () => alert, ROOM, 0), "failed");
  down = false;
  assert.equal(await sendResultAlert(db, async () => alert, ROOM, 60), "sent");
});

test("off until the private chat is set", async () => {
  process.env.TELEGRAM_ADMIN_CHAT_ID = "";
  assert.equal(await sendResultAlert(db, async () => alert, ROOM, 0), "off");
});
