import test from "node:test";
import assert from "node:assert/strict";
import { speedOf } from "./connection.ts";
import { isMovedNodeError, scrub, whereFrom } from "./error-report.ts";
import { cleanProps } from "./analytics/sanitize.ts";

test("connection speed: data saver and 2G are minimal, 3G is slow, unknown is normal", () => {
  assert.equal(speedOf(undefined), "normal");
  assert.equal(speedOf({ effectiveType: "4g" }), "normal");
  assert.equal(speedOf({ effectiveType: "3g" }), "slow");
  assert.equal(speedOf({ effectiveType: "slow-2g" }), "minimal");
  assert.equal(speedOf({ effectiveType: "4g", saveData: true }), "minimal");
});

test("crash records keep the message and lose anything personal", () => {
  const s = scrub("Cannot read properties of undefined (reading 'home') for ada@example.com 0x926A1a138Ac84c3925b6f345aD7B1Cdd09a82a22 https://rivaly.fun/rooms?code=ABC 123456789");
  assert.match(s, /reading 'home'/);
  assert.doesNotMatch(s, /ada|926A1a|rivaly\.fun|123456/);
  assert.ok(s.length <= 120);
});

test("crash records name the place, and the endpoint accepts it", () => {
  const at = whereFrom("TypeError: x\n    at a (https://rivaly.fun/_next/static/chunks/0abc.js:3:4567)\n    at b (https://rivaly.fun/_next/static/chunks/0def.js:9:12)");
  assert.equal(at, "0abc.js:3:4567 0def.js:9:12");
  assert.equal(whereFrom(undefined), "");
  assert.deepEqual(cleanProps({ message: scrub("boom"), at }), { message: "boom", at });
});

test("a node moved by page translation is recognised, other errors aren't", () => {
  assert.equal(isMovedNodeError({ name: "NotFoundError", message: "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node." }), true);
  assert.equal(isMovedNodeError({ name: "NotFoundError", message: "The object can not be found here." }), true);
  assert.equal(isMovedNodeError({ name: "TypeError", message: "insertBefore" }), false);
});
