import { test } from "node:test";
import assert from "node:assert/strict";
import { publicCopies, TooBusy, type Copy } from "./public-copy.ts";

// A stand-in for the shared store: it hands out an old copy and refreshes it
// behind, as the real one does, and every server shares it.
function world({ revalidateMs = 4_000 } = {}) {
  const w = { at: 1_000_000, reads: 0, down: false, value: "a" as string | null };
  const long = new Map<string, Copy<string | null>>();
  const slots = new Map<string, Copy<string | null>>();
  const source = async (): Promise<Copy<string | null>> => {
    w.reads += 1;
    await new Promise((r) => setTimeout(r, 2));
    if (w.down) throw new Error("down");
    return { at: w.at, value: w.value };
  };
  const store = {
    any: async (k: string) => {
      const c = long.get(k);
      if (!c) {
        const fresh = await source();
        long.set(k, fresh);
        return fresh;
      }
      if (w.at - c.at >= revalidateMs) void source().then((f) => long.set(k, f), () => undefined);
      return c;
    },
    slot: async (k: string, s: number) => {
      const id = `${k}:${s}`;
      const c = slots.get(id) ?? (await source());
      slots.set(id, c);
      return c;
    },
  };
  const server = (over = {}) => publicCopies<string | null>(store, { maxAgeMs: 6_000, localMs: 1_000, retryMs: 3_000 }, { now: () => w.at, ...over });
  return { w, server };
}

test("a flood on one page reads the source a handful of times, not once per visit", async () => {
  const { w, server } = world();
  const servers = Array.from({ length: 20 }, () => server());
  await servers[0]("room");
  for (let second = 0; second < 30; second++) {
    w.at += 1_000;
    await Promise.all(servers.flatMap((s) => Array.from({ length: 100 }, () => s("room"))));
    await new Promise((r) => setTimeout(r, 5));
  }
  // 60,000 visits in 30 seconds. At worst each server refreshes once per four seconds.
  assert.ok(w.reads <= 20 * 8 + 1, `${w.reads} reads`);
});

test("a quiet page never shows a copy older than the limit", async () => {
  const { w, server } = world();
  const read = server();
  assert.equal(await read("room"), "a");
  w.at += 3 * 60 * 60_000;
  w.value = "b";
  assert.equal(await read("room"), "b");
});

test("while the source is down, the last good copy is shown however old it is", async () => {
  const { w, server } = world();
  await server()("room");
  w.down = true;
  w.at += 60 * 60_000;
  assert.equal(await server()("room"), "a", "even on a server that never read it");
});

test("something that isn't there is remembered too", async () => {
  const { w, server } = world();
  w.value = null;
  const read = server();
  for (let i = 0; i < 500; i++) assert.equal(await read("made-up"), null);
  assert.equal(w.reads, 1);
});

test("endless made-up ids stop reaching the source, and known pages keep working", async () => {
  const { w, server } = world();
  const read = server({ newKeys: 50 });
  await read("room");
  const all = await Promise.allSettled(Array.from({ length: 1_000 }, (_, i) => read(`x${i}`)));
  assert.equal(w.reads, 50);
  assert.ok(all.slice(60).every((r) => r.status === "rejected" && r.reason instanceof TooBusy));
  assert.equal(await read("room"), "a");
  w.at += 10_000;
  assert.equal(await read("another"), "a");
});

test("copies are kept per page, and only so many", async () => {
  const { w, server } = world();
  const read = server({ keep: 2 });
  await read("one");
  w.value = "z";
  assert.equal(await read("two"), "z");
  assert.equal(await read("one"), "a");
  await read("three");
  assert.equal(await read("one"), "a");
});
