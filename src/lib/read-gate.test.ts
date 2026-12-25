import assert from "node:assert/strict";
import test from "node:test";
import { readGate, Resting } from "./read-gate.ts";

const options = { most: 3, restAfter: 2, restMs: 1_000 };
const refused = (r: PromiseSettledResult<unknown>) => r.status === "rejected" && r.reason instanceof Resting;

test("only so many reads run at once", async () => {
  const through = readGate(options);
  let started = 0;
  const all = await Promise.allSettled(Array.from({ length: 10 }, () => through(async () => (started++, await new Promise((r) => setTimeout(r, 5)), { status: 200 }))));
  assert.equal(started, 3);
  assert.equal(all.filter(refused).length, 7);
  assert.equal((await through(async () => ({ status: 200 }))).status, 200);
});

test("after failures it rests, tries one read, then opens again", async () => {
  let at = 0;
  let reads = 0;
  let status = 503;
  const through = readGate(options, () => at);
  const read = () => through(async () => (reads++, { status }));
  await read();
  await read();
  await assert.rejects(read(), Resting);
  assert.equal(reads, 2);
  at = 1_000;
  assert.equal((await Promise.allSettled([read(), read(), read()])).filter(refused).length, 2);
  await assert.rejects(read(), Resting, "still failing: rests again");
  at = 2_000;
  status = 200;
  await read();
  assert.equal((await Promise.allSettled([read(), read()])).filter(refused).length, 0);
});

test("a refused request is an answer, and a timeout is a failure", async () => {
  const through = readGate(options, () => 0);
  for (let i = 0; i < 5; i++) await through(async () => ({ status: 404 }));
  for (let i = 0; i < 2; i++) await assert.rejects(through(async () => Promise.reject(new Error("timeout"))), /timeout/);
  await assert.rejects(through(async () => ({ status: 200 })), Resting);
});
