import { test } from "node:test";
import assert from "node:assert/strict";
import { keepTrying } from "./keep-trying.ts";

const failing = (failures: number) => {
  let calls = 0;
  return {
    calls: () => calls,
    load: async () => {
      calls++;
      if (calls <= failures) throw new Error(`cut off ${calls}`);
      return "kit";
    },
  };
};

test("a download that works is asked for once", async () => {
  const d = failing(0);
  assert.equal(await keepTrying(d.load, { waits: [1, 1] }), "kit");
  assert.equal(d.calls(), 1);
});

test("a download that was cut off is tried again by itself", async () => {
  const d = failing(2);
  assert.equal(await keepTrying(d.load, { waits: [1, 1, 1] }), "kit");
  assert.equal(d.calls(), 3);
});

test("it gives up with the last error once the tries run out", async () => {
  const d = failing(99);
  await assert.rejects(keepTrying(d.load, { waits: [1, 1] }), /cut off 3/);
  assert.equal(d.calls(), 3);
});

test("it stops when nobody is waiting any more", async () => {
  const d = failing(99);
  await assert.rejects(keepTrying(d.load, { waits: [1, 1], stopped: () => d.calls() >= 1 }), /cut off 1/);
  assert.equal(d.calls(), 1);
});
