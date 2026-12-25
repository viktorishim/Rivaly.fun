import assert from "node:assert/strict";
import test from "node:test";
import { answer, drawnOnce, type Picture } from "./drawn.ts";

const picture = (n: number): Picture => ({ body: new Uint8Array([n]), type: "image/png", cache: "no-store" });

function world(options = {}) {
  const w = { at: 0, drawn: 0 };
  const drawn = drawnOnce({ keepMs: 1_000, most: 5, ...options }, () => w.at);
  return { w, ask: (key: string) => drawn(key, async () => async () => picture(++w.drawn)), drawn };
}

test("a crowd asking for one picture is one drawing, renewed after a while", async () => {
  const { w, ask } = world();
  await Promise.all(Array.from({ length: 100 }, () => ask("a")));
  assert.equal(w.drawn, 1);
  w.at = 1_000;
  await ask("a");
  assert.equal(w.drawn, 2);
});

test("only so many new pictures are drawn, and ones already made still show", async () => {
  const { w, ask } = world();
  await ask("a");
  const all = await Promise.all(Array.from({ length: 30 }, (_, i) => ask(`x${i}`)));
  assert.equal(w.drawn, 5);
  assert.equal(all.filter((o) => o === "busy").length, 26);
  assert.notEqual(await ask("a"), "busy");
});

test("addresses that lead nowhere never use up a drawing", async () => {
  const { w, ask, drawn } = world();
  for (let i = 0; i < 50; i++) assert.equal(await drawn(`none${i}`, async () => null), "missing");
  await ask("a");
  assert.equal(w.drawn, 1);
});

test("a failed drawing is tried again, and only so many are kept", async () => {
  const { w, ask, drawn } = world({ keep: 2 });
  await assert.rejects(drawn("a", async () => async () => Promise.reject(new Error("no"))));
  await ask("a");
  await ask("b");
  await ask("c");
  assert.equal(w.drawn, 3);
  await ask("a");
  assert.equal(w.drawn, 4);
});

test("answers", async () => {
  assert.equal(answer("missing").status, 404);
  assert.equal(answer("busy").status, 503);
  assert.equal(answer(picture(1)).status, 200);
});
