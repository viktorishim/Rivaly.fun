import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { isDue, newTarget, probe, record } from "../../worker/src/watchdog.ts";

const MIN = 60_000;

test("one bad check says nothing, the second alerts once, and recovery is reported", () => {
  const t = newTarget("The site");
  assert.equal(record(t, "error 500", 0), null);
  assert.match(record(t, "error 500", MIN)!, /The site is not answering, since 00:00 UTC \(error 500\)/);
  assert.equal(record(t, "error 500", 2 * MIN), null);
  assert.match(record(t, null, 10 * MIN)!, /The site is back.*about 10 min/);
  assert.equal(record(t, null, 11 * MIN), null);
});

test("a blip that recovers by itself is never mentioned", () => {
  const t = newTarget("The database");
  record(t, "can't connect", 0);
  assert.equal(record(t, null, MIN), null);
  assert.equal(record(t, "can't connect", 2 * MIN), null);
});

test("a long outage is repeated once an hour", () => {
  const t = newTarget("The site");
  const sent = Array.from({ length: 125 }, (_, i) => record(t, "error 522", i * MIN)).filter(Boolean);
  assert.equal(sent.length, 3);
  assert.match(sent[1]!, /still not answering/);
});

test("probe tells a good answer from a bad one and from none", async () => {
  const server = createServer((req, res) => res.writeHead(req.url === "/ok" ? 200 : 522).end());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  assert.equal(await probe(`${base}/ok`), null);
  assert.equal(await probe(`${base}/bad`), "error 522");
  await new Promise((r) => server.close(r));
  assert.equal(await probe(`${base}/ok`), "can't connect");
});

test("a healthy target is checked at its own pace, a failing one every time", () => {
  const t = newTarget("The site");
  assert.equal(isDue(t, 0, 300_000, 60_000), false);
  assert.equal(isDue(t, 0, 300_000, 300_000), true);
  record(t, "error 500", 300_000);
  assert.equal(isDue(t, 300_000, 300_000, 360_000), true);
});
