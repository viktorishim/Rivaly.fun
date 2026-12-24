import test from "node:test";
import assert from "node:assert/strict";
import { lookDelay, onReturn, viewKey } from "./feed-rules.ts";

test("coming straight back leaves the feed alone", () => {
  assert.equal(onReturn(5_000, 0), "leave");
  assert.equal(onReturn(5_000, 4_000), "leave");
});

test("a new mix only replaces the feed at the top; further down nobody loses their place", () => {
  assert.equal(onReturn(5 * 60_000, 0), "replace");
  assert.equal(onReturn(5 * 60_000, 2_000), "look");
  assert.equal(onReturn(60_000, 0), "look");
});

test("a goal is looked for at once; a burst asks at most every ten seconds", () => {
  assert.equal(lookDelay(60_000), 1_200);
  assert.equal(lookDelay(2_000), 8_000);
});

test("each person, scope and match has its own feed", () => {
  const keys = [viewKey("a", "global", null), viewKey("b", "global", null), viewKey("a", "following", null), viewKey("a", "global", "m1")];
  assert.equal(new Set(keys).size, 4);
});
