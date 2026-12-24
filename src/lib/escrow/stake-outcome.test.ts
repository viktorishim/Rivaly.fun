import test from "node:test";
import assert from "node:assert/strict";
import { failedStakeMessage, followStake, STILL_CHECKING, type Placed, type StakeOutcome } from "./stake-outcome.ts";
import { limitsLabel, lowestCap } from "../stake-limits.ts";

const done: StakeOutcome = { state: "done", roomId: "r1", inviteCode: "ABC", signature: "0x1" };

function run(answers: (StakeOutcome | Error)[], resend: () => Promise<Placed> = async () => assert.fail("must not resend")) {
  let t = 0;
  let checks = 0;
  const p = followStake({
    check: async () => {
      const a = answers[Math.min(checks++, answers.length - 1)];
      if (a instanceof Error) throw a;
      return a;
    },
    resend,
    wait: async (ms) => void (t += ms),
    now: () => t,
    giveUpMs: 60_000,
  });
  return p.then((res) => ({ res, checks }));
}

test("a stake that landed while the connection was gone is found, not sent again", async () => {
  const { res } = await run([new Error("offline"), new Error("offline"), { state: "pending" }, done]);
  assert.deepEqual(res, { ok: true, roomId: "r1", inviteCode: "ABC", signature: "0x1" });
});

test("a stake the server never got is sent again once, and its answer is used", async () => {
  let sent = 0;
  const { res } = await run([{ state: "unsent" }], async () => {
    sent++;
    return { ok: true, roomId: "r2", inviteCode: null, signature: "0x2" };
  });
  assert.equal(sent, 1);
  assert.equal(res.ok && res.roomId, "r2");
});

test("resending stops after two tries", async () => {
  let sent = 0;
  const { res } = await run([{ state: "unsent" }], async () => {
    sent++;
    throw new Error("offline");
  });
  assert.equal(sent, 2);
  assert.deepEqual(res, { ok: false, error: STILL_CHECKING, pending: true });
});

test("no answer never reads as a failure", async () => {
  const { res } = await run([{ state: "pending" }]);
  assert.deepEqual(res, { ok: false, error: STILL_CHECKING, pending: true });
});

test("a failure says where the money is", async () => {
  assert.match(failedStakeMessage("refund_queued:stake_refund:1", "join", 500), /\$5\.00 is on its way back/);
  assert.match(failedStakeMessage("paid_by_settlement", "create", 500), /returned to your wallet automatically/);
  assert.match(failedStakeMessage("never sent", "create", 500), /Nothing was taken/);
  assert.match(failedStakeMessage(null, "create", 500), /Nothing was taken/);
  assert.equal(failedStakeMessage("Your wallet's signature didn't match — try again.", "join", 1), "Your wallet's signature didn't match — try again.");
});

test("limits show the lowest real cap, and never claim there is none", () => {
  assert.equal(lowestCap(10_000, null), 10_000);
  assert.equal(lowestCap(10_000, 5_000, undefined), 5_000);
  assert.equal(lowestCap(100_000_000, null), null);
  assert.match(limitsLabel({ minCents: 100, maxCents: 10_000 }), /^\$1(\.00)?–\$100(\.00)?$/);
  assert.match(limitsLabel({ minCents: 100, maxCents: null }), /^From \$1/);
});
