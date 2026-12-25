import { test } from "node:test";
import assert from "node:assert/strict";
import { sharedRead } from "./shared-read.ts";

const later = <T>(value: T, ms = 5) => new Promise<T>((r) => setTimeout(() => r(value), ms));

function setup(freshMs = 1000, retryMs = 5000) {
  const s = { at: 0, calls: 0, down: false, value: "a" };
  const read = sharedRead(
    async () => {
      s.calls += 1;
      await later(null);
      if (s.down) throw new Error("down");
      return s.value;
    },
    { freshMs, retryMs },
    () => s.at,
  );
  return { s, read };
}

test("a thousand visitors at once make one read", async () => {
  const { s, read } = setup();
  const all = await Promise.all(Array.from({ length: 1000 }, read));
  assert.equal(s.calls, 1);
  assert.ok(all.every((v) => v === "a"));
});

test("a fresh copy is reused, an old one is read again once", async () => {
  const { s, read } = setup();
  await read();
  s.at = 999;
  await read();
  assert.equal(s.calls, 1);
  s.at = 1000;
  s.value = "b";
  const all = await Promise.all(Array.from({ length: 50 }, read));
  assert.equal(s.calls, 2);
  assert.equal(all[0], "b");
  assert.equal(await read(), "b");
});

test("while the source is down the last good copy is served, with one try per pause", async () => {
  const { s, read } = setup();
  await read();
  s.down = true;
  s.at = 2000;
  for (let i = 0; i < 200; i++) assert.equal(await read(), "a");
  assert.equal(s.calls, 2);
  s.at = 7001;
  assert.equal(await read(), "a");
  assert.equal(s.calls, 3);
  s.down = false;
  s.value = "c";
  s.at = 12_100;
  assert.equal(await read(), "c");
});

test("with no copy at all it fails fast instead of asking again and again", async () => {
  const { s, read } = setup();
  s.down = true;
  const first = await Promise.allSettled(Array.from({ length: 300 }, read));
  assert.ok(first.every((r) => r.status === "rejected"));
  await assert.rejects(read());
  assert.equal(s.calls, 1);
  s.down = false;
  s.at = 5001;
  assert.equal(await read(), "a");
});

test("a slow read never holds up a visitor who can have the older copy", async () => {
  let slow = false;
  let at = 0;
  const read = sharedRead(async () => (slow ? later("new", 300) : "old"), { freshMs: 10, retryMs: 10, waitMs: 20 }, () => at);
  await read();
  slow = true;
  at = 100;
  assert.equal(await read(), "old");
  await later(null, 320);
  assert.equal(await read(), "new");
});
