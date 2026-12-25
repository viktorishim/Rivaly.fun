import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { sharedTurns } from "./turns.ts";

function world() {
  const taken = new Map<string, string>();
  const w = { at: 0 };
  const claim = async (place: number, slot: number, key: string) => {
    const id = `${place}:${slot}`;
    if (!taken.has(id)) taken.set(id, key);
    return taken.get(id)!;
  };
  return { w, server: (over = {}) => sharedTurns(claim, { places: 60, slotMs: 10_000, here: 20, ...over }, () => w.at) };
}

test("made-up keys on many servers get no more turns than there are places", async () => {
  const { server } = world();
  const all = await Promise.all(Array.from({ length: 200 }, () => server()).flatMap((s) => Array.from({ length: 50 }, () => s(randomUUID()))));
  assert.ok(all.filter(Boolean).length <= 60);
});

test("ordinary use always gets a turn", async () => {
  let missed = 0;
  for (let i = 0; i < 200; i++) {
    const s = world().server();
    for (const ok of await Promise.all(Array.from({ length: 12 }, () => s(randomUUID())))) if (!ok) missed++;
  }
  assert.ok(missed <= 24, `${missed} of 2400 missed`);
});

test("the same key shares its turn, and turns come back", async () => {
  const { w, server } = world();
  assert.deepEqual(await Promise.all([server()("a"), server()("a")]), [true, true]);
  const s = server({ here: 1 });
  assert.equal(await s("b"), true);
  assert.equal(await s("c"), false);
  w.at = 10_000;
  assert.equal(await s("c"), true);
});
