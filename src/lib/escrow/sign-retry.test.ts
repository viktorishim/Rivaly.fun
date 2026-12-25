import test from "node:test";
import assert from "node:assert/strict";
import type { TypedDataDefinition } from "viem";
import { FIRST_SIGN_LIMIT_MS, SECOND_SIGN_LIMIT_MS, isSigningPageFailure, signWithRetry } from "./sign-retry.ts";

type Prep = { ok: true; id: string };
type Fail = { ok: false; error: string };
const DATA = {} as TypedDataDefinition;
const PAGE = new Error('An unknown RPC error occurred. (cause: Failed to load iframe after all retry attempts... context: {"iframeLoadTimeout":20000})');
const SILENT = new Error("An unknown RPC error occurred. (cause: No handlers were registered for message of type getWallet)");
const isPageFailure = (e: unknown) => isSigningPageFailure((e as Error).message);

/** A wallet that plays back one step per signature asked for. */
function setup(steps: (Error | "ok")[], again: Prep | Fail = { ok: true, id: "second" }, perStake = 1) {
  const log: string[] = [];
  const run = () =>
    signWithRetry<Prep | Fail, string[]>({
      prep: { ok: true, id: "first" },
      wallet: async () => {
        const s = steps.shift();
        if (s !== "ok") throw s ?? new Error("asked too often");
        return "0xsig";
      },
      sign: async (prep, wallet, limit) => {
        log.push(`${prep.id}:${limit}`);
        const out: string[] = [];
        for (let i = 0; i < perStake; i++) out.push(await wallet(DATA));
        return out;
      },
      prepareAgain: async () => (log.push("prepare"), again),
      isPageFailure,
      onRetry: () => log.push("retry"),
    });
  return { run, log };
}

test("a wallet that signs first time is asked once", async () => {
  const { run, log } = setup(["ok"]);
  const r = await run();
  assert.ok(r.ok && r.prep.id === "first");
  assert.deepEqual(log, [`first:${FIRST_SIGN_LIMIT_MS}`]);
});

test("a signing page that didn't open is tried once more, on a fresh stake", async () => {
  const { run, log } = setup([PAGE, "ok"]);
  const r = await run();
  assert.ok(r.ok && r.prep.id === "second");
  assert.deepEqual(log, [`first:${FIRST_SIGN_LIMIT_MS}`, "retry", "prepare", `second:${SECOND_SIGN_LIMIT_MS}`]);
});

test("a signing page that opened but didn't answer is tried once more too", async () => {
  const { run, log } = setup([SILENT, "ok"]);
  const r = await run();
  assert.ok(r.ok && r.prep.id === "second");
  assert.deepEqual(log, [`first:${FIRST_SIGN_LIMIT_MS}`, "retry", "prepare", `second:${SECOND_SIGN_LIMIT_MS}`]);
});

test("a page that stays silent is not asked a third time", async () => {
  const { run, log } = setup([SILENT, SILENT, "ok"]);
  await assert.rejects(run, /No handlers were registered/);
  assert.equal(log.filter((l) => l === "prepare").length, 1);
});

test("it gives up after the second try", async () => {
  const { run, log } = setup([PAGE, PAGE, "ok"]);
  await assert.rejects(run, /Failed to load iframe/);
  assert.equal(log.filter((l) => l === "prepare").length, 1);
});

test("any other wallet error is not retried", async () => {
  for (const e of [new Error("User rejected the request"), new Error("The wallet didn't answer within 60s"), new Error("the prepared stake doesn't match what was picked")]) {
    const { run, log } = setup([e, "ok"]);
    await assert.rejects(run, e);
    assert.equal(log.length, 1);
  }
});

test("nothing is signed again once one signature came back", async () => {
  const { run, log } = setup(["ok", PAGE, "ok", "ok"], undefined, 2);
  await assert.rejects(run, /Failed to load iframe/);
  assert.equal(log.length, 1);
});

test("a room that closed meanwhile says so instead of signing", async () => {
  const { run, log } = setup([PAGE, "ok"], { ok: false, error: "Stakes are closed" });
  assert.deepEqual(await run(), { ok: false, error: "Stakes are closed" });
  assert.equal(log.at(-1), "prepare");
});
