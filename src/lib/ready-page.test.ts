import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FRESH_HEADER, FRESH_PARAM, readyPages } from "./ready-page.ts";

const at = (path: string) => new Request(`https://rivaly.test${path}`);

test("a crowd is one drawing of the page, and browsers never keep it", async () => {
  let drawn = 0;
  const respond = readyPages(async () => (drawn++, { html: "<html>hi</html>", link: null }));
  const all = await Promise.all(Array.from({ length: 200 }, () => respond(at("/home"), "/home")));
  assert.equal(drawn, 1);
  assert.equal(await all[0].text(), "<html>hi</html>");
  assert.match(all[0].headers.get("cache-control") ?? "", /no-store/);
  assert.match(all[0].headers.get("vercel-cdn-cache-control") ?? "", /max-age=10/);
});

test("with no copy to show, the visitor gets the page drawn for them", async () => {
  const respond = readyPages(async () => {
    throw new Error("down");
  });
  const res = await respond(at("/home"), "/home");
  assert.equal(res.status, 307);
  assert.equal(res.headers.get("location"), `/home?${FRESH_PARAM}=1`);
  assert.equal(res.headers.get("vercel-cdn-cache-control"), null);
});

test("with no copy, only a few pages are drawn and the rest try again by themselves", async () => {
  const respond = readyPages(async () => {
    throw new Error("down");
  });
  const all = await Promise.all(Array.from({ length: 50 }, () => respond(at("/home"), "/home")));
  assert.equal(all.filter((r) => r.status === 307).length, 3);
  const busy = all.filter((r) => r.status === 503);
  assert.equal(busy.length, 47);
  assert.match(await busy[0].text(), /http-equiv="refresh"/);
  assert.match(busy[0].headers.get("cache-control") ?? "", /no-store/);
});

test("each room has its own page, and only so many are kept", async () => {
  let drawn = 0;
  const respond = readyPages(async (url) => (drawn++, { html: url, link: null }));
  for (let i = 0; i < 60; i++) assert.equal(await (await respond(at("/x"), `/rooms/${i}`)).text(), `https://rivaly.test/rooms/${i}`);
  await respond(at("/x"), "/rooms/59");
  assert.equal(drawn, 60);
  await respond(at("/x"), "/rooms/0");
  assert.equal(drawn, 61);
});

test("someone with a session, an action, an invite or our own request never gets the shared page", () => {
  const config = readFileSync(new URL("../../next.config.ts", import.meta.url), "utf8");
  const proxy = readFileSync(new URL("../proxy.ts", import.meta.url), "utf8");
  const cookies = [...proxy.matchAll(/key: "(sb-[^"]+)"/g)].map((m) => m[1]);
  assert.equal(cookies.length, 2);
  for (const key of [...cookies, "rsc", "next-action", FRESH_HEADER, FRESH_PARAM, "code", "side"]) assert.ok(config.includes(`"${key}"`), key);
  const shared = config.split("\n").filter((line) => line.includes('destination: "/ready/'));
  assert.equal(shared.length, 5);
  assert.ok(shared.every((line) => /missing(,|: \[\.\.\.missing,)/.test(line)));
});

test("addresses with nothing at them share one page, each with its own address in it", async () => {
  let drawn = 0;
  const respond = readyPages(async () => (drawn++, { html: "<a href=/rooms/none>", link: null }));
  const pages = await Promise.all(["a", "b", "c"].map(async (id) => (await respond(at("/x"), "/rooms/none", (html) => html.replaceAll("none", id))).text()));
  assert.deepEqual(pages, ["<a href=/rooms/a>", "<a href=/rooms/b>", "<a href=/rooms/c>"]);
  assert.equal(drawn, 1);
});
