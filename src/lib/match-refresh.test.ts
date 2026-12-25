import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeNearby } from "./match-refresh.ts";

const m = (id: string, hour: number, score = 0) => ({ id, kickoffAt: new Date(hour * 3600_000).toISOString(), score });

test("nearby matches are replaced and later ones kept", () => {
  const out = mergeNearby([m("a", 10), m("b", 12), m("c", 90)], [m("a", 10, 2), m("b", 12)], 0, 16 * 3600_000);
  assert.deepEqual(out.map((x) => [x.id, x.score]), [["a", 2], ["b", 0], ["c", 0]]);
});

test("a match moved closer appears once, at its new time", () => {
  const out = mergeNearby([m("a", 10), m("c", 90)], [m("a", 10), m("c", 14)], 0, 16 * 3600_000);
  assert.deepEqual(out.map((x) => x.id), ["a", "c"]);
  assert.equal(out[1].kickoffAt, m("c", 14).kickoffAt);
});

test("a match that's no longer nearby is dropped until the full list is read again", () => {
  assert.deepEqual(mergeNearby([m("a", 10), m("c", 90)], [], 0, 16 * 3600_000).map((x) => x.id), ["c"]);
});
