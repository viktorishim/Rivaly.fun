import assert from "node:assert/strict";
import test from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { sessionChecker, sessionCookieName, sessionToken } from "./session-check.ts";

const NAME = "sb-abc-auth-token";
const ours = await generateKeyPair("ES256");
const theirs = await generateKeyPair("ES256");
const set = { keys: [{ ...(await exportJWK(ours.publicKey)), kid: "k1", alg: "ES256", use: "sig" }] };
const token = (key: CryptoKey, kid: string | undefined, exp: number) => new SignJWT({ sub: "someone" }).setProtectedHeader({ alg: "ES256", kid }).setExpirationTime(exp).sign(key);
const later = Math.floor(Date.now() / 1000) + 3600;
const cookie = (access_token: string) => "base64-" + Buffer.from(JSON.stringify({ access_token, user: { name: "Zoë" } })).toString("base64url");
const one = (value: string) => [{ name: NAME, value }];

async function ready(options = {}) {
  const check = sessionChecker(async () => set, options);
  await check(one(cookie("a.b.c")), NAME); // starts reading the keys
  await new Promise((r) => setTimeout(r, 5));
  return check;
}

test("the cookie's name follows the project's address", () => {
  assert.equal(sessionCookieName("https://abc.supabase.co"), NAME);
});

test("a token is found whole, in parts, or not at all", async () => {
  const t = await token(ours.privateKey, "k1", later);
  const c = cookie(t);
  assert.equal(sessionToken(one(c), NAME), t);
  assert.equal(sessionToken([{ name: `${NAME}.1`, value: c.slice(100) }, { name: `${NAME}.0`, value: c.slice(0, 100) }], NAME), t);
  assert.equal(sessionToken(one(JSON.stringify({ access_token: t })), NAME), t);
  for (const bad of ["", "junk", "base64-%%%", "base64-e30", "null"]) assert.equal(sessionToken(one(bad), NAME), null);
});

test("a real session passes, even an expired one that needs refreshing", async () => {
  const check = await ready();
  assert.deepEqual(await check(one(cookie(await token(ours.privateKey, "k1", later))), NAME), { ask: true, check: "signed" });
  assert.deepEqual(await check(one(cookie(await token(ours.privateKey, "k1", later - 90_000))), NAME), { ask: true, check: "signed" });
});

test("a made-up session is turned away without asking anyone", async () => {
  const check = await ready();
  const real = await token(ours.privateKey, "k1", later);
  const [head, , sig] = real.split(".");
  const altered = [head, Buffer.from(JSON.stringify({ sub: "someone-else", exp: later })).toString("base64url"), sig].join(".");
  for (const t of [await token(theirs.privateKey, "k1", later), altered, "not-a-token"]) assert.deepEqual(await check(one(cookie(t)), NAME), { ask: false, check: "made-up" });
});

test("anything it can't judge is left to the auth server, up to a limit", async () => {
  let left = 2;
  const check = await ready({ mayBeUnsure: () => left-- > 0 });
  const newer = one(cookie(await token(theirs.privateKey, "k2", later)));
  assert.deepEqual(await check(newer, NAME), { ask: true, check: "unsure" });
  assert.deepEqual(await check(newer, NAME), { ask: true, check: "unsure" });
  assert.deepEqual(await check(newer, NAME), { ask: false, check: "unsure" });
});

test("with no keys to be had, real sessions still go through", async () => {
  const check = sessionChecker(async () => {
    throw new Error("down");
  });
  const c = one(cookie(await token(ours.privateKey, "k1", later)));
  for (let i = 0; i < 5; i++) assert.equal((await check(c, NAME)).ask, true);
});
