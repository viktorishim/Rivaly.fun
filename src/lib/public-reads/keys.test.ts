import assert from "node:assert/strict";
import { test } from "node:test";
import { chunks, manyIds, MAX_IDS, oneId, only, searchTerm } from "./keys.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("only the listed words are accepted", () => {
  assert.equal(only("near", "full")("near"), "near");
  assert.equal(only("near", "full")("everything"), null);
});

test("an id has to be a whole id", () => {
  assert.equal(oneId(id(1).toUpperCase()), id(1));
  assert.equal(oneId(`${id(1)}&select=*`), null);
  assert.equal(oneId(""), null);
});

test("the same ids in any order are one key, and there's a limit", () => {
  assert.equal(manyIds([id(2), id(1), id(2)].join(",")), [id(1), id(2)].join(","));
  assert.equal(manyIds(Array.from({ length: MAX_IDS + 1 }, (_, i) => id(i)).join(",")), null);
  assert.equal(manyIds(`${id(1)},nope`), null);
  assert.equal(manyIds(""), null);
});

test("long lists split into batches the reader accepts", () => {
  const parts = chunks(Array.from({ length: 120 }, (_, i) => id(i)));
  assert.deepEqual(parts.map((p) => p.length), [50, 50, 20]);
  assert.ok(parts.every((p) => manyIds(p.join(",")) !== null));
  assert.deepEqual(chunks([]), []);
});

test("a search can't carry filter syntax", () => {
  assert.equal(searchTerm("@Warren"), "warren");
  assert.equal(searchTerm("a"), null);
  assert.equal(searchTerm("%%"), null);
  assert.equal(searchTerm("x".repeat(41)), null);
  assert.ok(!/[,()%_\\."]/.test(searchTerm('jo,id.eq.1)"%_') ?? ""));
});
