import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The session refresh runs only for visitors with a session cookie, whole or split in parts.
const source = readFileSync(new URL("./proxy.ts", import.meta.url), "utf8");

test("both forms of the session cookie are matched, for the same project", () => {
  const keys = [...source.matchAll(/key: "([^"]+)"/g)].map((m) => m[1]);
  assert.equal(keys.length, 2);
  assert.match(keys[0], /^sb-[a-z]{20}-auth-token$/);
  assert.equal(keys[1], `${keys[0]}.0`);
});

test("both rules cover the same pages, and admin is always checked", () => {
  const sources = [...source.matchAll(/source: (".+"),/g)].map((m) => m[1]);
  assert.equal(sources.length, 2);
  assert.equal(sources[0], sources[1]);
  assert.match(source, /"\/admin\/:path\*"/);
});
