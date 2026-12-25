import { test } from "node:test";
import assert from "node:assert/strict";
import { oncePerWindow } from "./once-per-window.ts";
import { allowance } from "../allowance.ts";

test("one visit per room and window does the work, across servers", async () => {
  let at = 0;
  let asked = 0;
  const kept = new Map<string, string>();
  const claim = async (key: string, window: number, mine: string) => {
    asked += 1;
    const id = `${key}:${window}`;
    if (!kept.has(id)) kept.set(id, mine);
    return kept.get(id)!;
  };
  const servers = Array.from({ length: 10 }, () => oncePerWindow({ windowMs: 15_000, claim, now: () => at }));
  const visit = async (room: string) => (await Promise.all(servers.flatMap((s) => Array.from({ length: 100 }, () => s(room))))).filter(Boolean).length;
  assert.equal(await visit("a"), 1);
  assert.equal(await visit("a"), 0);
  assert.equal(asked, 10);
  assert.equal(await visit("b"), 1);
  at = 15_000;
  assert.equal(await visit("a"), 1);
});

test("an allowance runs out and comes back", () => {
  let at = 1_000;
  const may = allowance(3, 1_000, () => at);
  at = 2_000;
  assert.deepEqual([may(), may(), may(), may()], [true, true, true, false]);
  at = 3_000;
  assert.equal(may(), true);
});
