import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ELYSIUM_CHAIN_ID, ELYSIUM_USDC, readWithdrawal, readWithdrawPrice, readWithdrawQuote, RelayMismatch, withdrawPriceBody, withdrawQuoteBody } from "./check.ts";
import { RelayError } from "./api.ts";
import { destinationError } from "./destination.ts";
import { relaySwitches } from "./flow.ts";
import { RELAY_NETWORKS, relayNetwork, type RelayNetwork } from "./networks.ts";
import { freeLeft, sendWithdrawal, startWithdrawal, withdrawalsOf, withdrawPrice } from "./withdraw.ts";

const ME = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const THEIRS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const OTHER = "0x000000000000000000000000000000000000bEEF";
const PAY_TO = "0x856533b33E4526cA3Df3b4dF4205955056D9d3f0";
const SOL = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const net = (id: string) => relayNetwork(id)!;
const base = net("base");
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Shaped like Relay's answer for $20 from Elysium: $19.94 arrives. */
function answer(network: RelayNetwork = base, recipient = network.route === "solana" ? SOL : THEIRS) {
  const zeros = "0".repeat(network.decimals - 6);
  const token = network.route === "evm" ? network.usdc.toLowerCase() : network.usdc;
  return {
    steps: [{ id: "deposit", kind: "transaction", depositAddress: { address: PAY_TO.toLowerCase(), type: "strict" } }],
    details: {
      recipient,
      currencyIn: { currency: { chainId: ELYSIUM_CHAIN_ID, address: ELYSIUM_USDC.toLowerCase() }, amount: "20000000" },
      currencyOut: { currency: { chainId: network.chainId, address: token }, amount: `19940000${zeros}` },
      timeEstimate: 1,
    },
    protocol: {
      v2: {
        orderData: {
          inputs: [{ refunds: [{ chainId: "elysium", recipient: ME }, { chainId: network.id, recipient }] }],
          output: { chainId: network.id as string, payments: [{ recipient, currency: token, minimumAmount: `19840300${zeros}`, expectedAmount: `19940000${zeros}` }], calls: [] as unknown[] },
        },
      },
    },
  };
}
const request = (network = base) => ({ network, recipient: network.route === "solana" ? SOL : THEIRS, wallet: ME, amountCents: 2000 });

describe("asking Relay for a one-time address", () => {
  it("sends Elysium's USDC to the person's address, and refunds only to their own wallet", () => {
    const b = withdrawQuoteBody(request());
    assert.equal(b.originChainId, 99_901);
    assert.equal(b.originCurrency, ELYSIUM_USDC);
    assert.equal(b.destinationChainId, 8453);
    assert.equal(b.destinationCurrency, base.usdc);
    assert.equal(b.amount, "20000000");
    assert.deepEqual([b.user, b.recipient, b.refundTo, b.recoveryAddress], [ME, THEIRS, ME, ME]);
    assert.equal(b.strict, true);
    assert.equal(b.slippageTolerance, "50");
  });
  it("names no one's wallet when it only wants a price", () => {
    for (const n of RELAY_NETWORKS) assert.ok(!JSON.stringify(withdrawPriceBody(n, 2000)).includes(ME));
  });
});

describe("checking the one-time address", () => {
  it("reads a good answer from every network", () => {
    for (const n of RELAY_NETWORKS) assert.deepEqual(readWithdrawQuote(answer(n), request(n)), { payTo: PAY_TO, arriveMicros: 19_940_000, seconds: 1 }, n.id);
  });
  const out = (a: ReturnType<typeof answer>) => a.protocol.v2.orderData.output;
  const wrong: [string, (a: ReturnType<typeof answer>) => void][] = [
    ["another recipient", (a) => (a.details.recipient = OTHER)],
    ["another sending network", (a) => (a.details.currencyIn.currency.chainId = 1)],
    ["another sending token", (a) => (a.details.currencyIn.currency.address = OTHER)],
    ["another amount", (a) => (a.details.currencyIn.amount = "30000000")],
    ["another destination network", (a) => (a.details.currencyOut.currency.chainId = 1)],
    ["another destination token", (a) => (a.details.currencyOut.currency.address = OTHER)],
    ["more out than in", (a) => (a.details.currencyOut.amount = "20000001")],
    ["nothing out", (a) => (a.details.currencyOut.amount = "0")],
    ["a fee over a quarter", (a) => (a.details.currencyOut.amount = "14900000")],
    ["an order paying someone else", (a) => (out(a).payments[0].recipient = OTHER)],
    ["an order paying someone else as well", (a) => out(a).payments.push({ ...out(a).payments[0], recipient: OTHER })],
    ["an order in another token", (a) => (out(a).payments[0].currency = OTHER)],
    ["an order on another network", (a) => (out(a).chainId = "ethereum")],
    ["an order that may pay far less", (a) => (out(a).payments[0].minimumAmount = "15000000")],
    ["an order with no minimum", (a) => (out(a).payments[0].minimumAmount = undefined as Any)],
    ["an order that calls a contract", (a) => out(a).calls.push({})],
    ["an order refunding someone else", (a) => (a.protocol.v2.orderData.inputs[0].refunds[0].recipient = OTHER)],
    ["an order refunding on a third network", (a) => (a.protocol.v2.orderData.inputs[0].refunds[1].chainId = "polygon")],
    ["no order", (a) => (a.protocol = {} as Any)],
    ["an extra step", (a) => a.steps.push(a.steps[0])],
    ["a reusable address", (a) => (a.steps[0].depositAddress.type = "open")],
    ["a malformed address", (a) => (a.steps[0].depositAddress.address = "0x1234")],
    ["the zero address", (a) => (a.steps[0].depositAddress.address = "0x0000000000000000000000000000000000000000")],
    ["their own wallet", (a) => (a.steps[0].depositAddress.address = ME)],
    ["the recipient itself", (a) => (a.steps[0].depositAddress.address = THEIRS)],
    ["the token", (a) => (a.steps[0].depositAddress.address = ELYSIUM_USDC)],
  ];
  for (const [name, change] of wrong)
    it(`refuses ${name}`, () => {
      const a = answer();
      change(a);
      assert.throws(() => readWithdrawQuote(a, request()), RelayMismatch);
    });
  it("refuses a Solana address that differs only in letter case", () => {
    const n = net("solana");
    assert.throws(() => readWithdrawQuote(answer(n, SOL.toLowerCase()), request(n)), RelayMismatch);
  });
  it("refuses an empty or odd answer", () => {
    for (const raw of [null, undefined, "", [], {}]) {
      assert.throws(() => readWithdrawQuote(raw, request()), RelayMismatch);
      assert.throws(() => readWithdrawPrice(raw, base, 2000), RelayMismatch);
    }
  });
});

describe("where a withdrawal may go", () => {
  const sol = net("solana");
  it("takes a real address for the network", () => {
    assert.equal(destinationError(base, THEIRS, ME), null);
    assert.equal(destinationError(base, THEIRS.toLowerCase(), ME), null);
    assert.equal(destinationError(sol, SOL, ME), null);
    assert.equal(destinationError(sol, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1w", ME), null);
  });
  it("catches a typo, the wrong kind of address, and dead ends", () => {
    for (const to of ["", "0x1234", SOL, THEIRS.replace("C8", "c8"), "0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dEaD"]) assert.match(destinationError(base, to, ME) ?? "", /isn’t a Base address/, to);
    for (const to of ["", THEIRS, SOL.slice(0, -3), `${SOL}1`, "1".repeat(32)]) assert.match(destinationError(sol, to, ME) ?? "", /isn’t a Solana address/, to);
    assert.match(destinationError(net("ethereum"), "x", ME)!, /an Ethereum/);
    assert.match(destinationError(net("xlayer"), "x", ME)!, /an X Layer/);
  });
  it("refuses their Rivaly wallet and the token itself", () => {
    assert.match(destinationError(base, ME, ME)!, /your Rivaly wallet/);
    assert.match(destinationError(base, base.usdc, ME)!, /token/);
    assert.match(destinationError(sol, sol.usdc, ME)!, /token/);
  });
});

// ── With a database ───────────────────────────────────────────────────

type Row = Record<string, Any>;
interface World {
  rows: Row[];
  jobs: Row[];
  broken?: boolean;
}
function fakeDb(w: World) {
  const from = (table: string) => {
    const tests: ((r: Row) => boolean)[] = [];
    let write: Row | null = null;
    const run = () => {
      if (w.broken) return { data: null, error: { message: "down" } };
      const found = (table === "chain_txs" ? w.jobs : w.rows).filter((r) => tests.every((t) => t(r)));
      if (write) found.forEach((r) => Object.assign(r, write));
      return { data: found.map((r) => ({ ...r })), error: null };
    };
    const q: Any = {
      select: () => q,
      order: () => q,
      limit: () => q,
      eq: (k: string, v: unknown) => (tests.push((r) => r[k] === v), q),
      neq: (k: string, v: unknown) => (tests.push((r) => r[k] !== v), q),
      match: (m: Row) => (tests.push((r) => Object.entries(m).every(([k, v]) => r[k] === v)), q),
      update: (v: Row) => ((write = v), q),
      insert: async (v: Row) => {
        if (w.broken) return { error: { message: "down" } };
        w.rows.push({ id: `w${w.rows.length + 1}`, state: "ready", send_key: null, reference: null, sent_at: null, ...v });
        return { error: null };
      },
      maybeSingle: async () => {
        const r = run();
        return { data: r.data?.[0] ?? null, error: r.error };
      },
      then: (done: (v: unknown) => unknown) => Promise.resolve(run()).then(done),
    };
    return q;
  };
  return { from } as unknown as Parameters<typeof startWithdrawal>[0];
}
const world = (): World => ({ rows: [], jobs: [] });
const me = { userId: "ada", wallet: ME } as const;
const NOW = Date.parse("2026-12-26T12:00:00Z");
const NONCE = 255;
const draftFor = (to: string, cents = 2000) => ({ to, transfer: { amount: `${cents * 10_000}n`, nonce: `${NONCE}n` } });
const KEY = `withdraw:${ME.toLowerCase()}:ff`;
const input = { network: "base", to: THEIRS, amountCents: 2000, shownMicros: 19_940_000, pin: "1234" };

type Prepare = Parameters<typeof startWithdrawal>[4];
const prepare: Prepare = async (to, cents) => ({ ok: true, draft: draftFor(to, cents) });
const start = (w: World, over: Partial<Record<keyof typeof input, unknown>> = {}, quote: () => Promise<unknown> = async () => answer(), prep = prepare) =>
  startWithdrawal(fakeDb(w), { quote }, me, { ...input, ...over } as typeof input, prep);

describe("starting a withdrawal", () => {
  it("sends the exact amount to the checked address, and writes down where it's really going", async () => {
    const w = world();
    const asked: Any[] = [];
    const res = await start(w, {}, undefined, async (...a) => (asked.push(a), prepare(...a)));
    assert.ok(res.ok);
    assert.deepEqual(asked, [[PAY_TO, 2000, "1234"]]);
    assert.equal(res.payTo, PAY_TO);
    const { recipient, pay_to, wallet, user_id, state, amount_micros, arrive_micros } = w.rows[0];
    assert.deepEqual([recipient, pay_to, wallet, user_id, state, amount_micros, arrive_micros], [THEIRS, PAY_TO, ME, "ada", "ready", 20_000_000, 19_940_000]);
  });
  it("asks Relay nothing when the network, address or amount is wrong", async () => {
    const never = async () => assert.fail("asked Relay");
    for (const bad of [{ network: "tron" }, { network: null }, { to: "0x12" }, { to: SOL }, { to: ME }, { to: null }, { amountCents: 199 }, { amountCents: 20.5 }, { amountCents: -1 }, { amountCents: "2000" }, { network: "ethereum", amountCents: 699 }]) {
      const w = world();
      assert.equal((await start(w, bad, never)).ok, false, JSON.stringify(bad));
      assert.equal(w.rows.length, 0);
    }
  });
  it("prepares nothing when Relay's answer is off", async () => {
    const bad = answer();
    bad.protocol.v2.orderData.output.payments[0].recipient = OTHER;
    const w = world();
    const res = await start(w, {}, async () => bad, async () => assert.fail("prepared"));
    assert.equal(res.ok, false);
    assert.equal(w.rows.length, 0);
  });
  it("stops when less would arrive than the screen showed", async () => {
    assert.match(((await start(world(), { shownMicros: 20_300_000 })) as Any).error, /price just changed/);
    assert.equal((await start(world(), { shownMicros: undefined })).ok, false);
    assert.equal((await start(world(), { shownMicros: 19_960_000 })).ok, true);
  });
  it("passes on what the PIN needs, and keeps nothing", async () => {
    const w = world();
    const res = await start(w, {}, undefined, async () => ({ ok: false, error: "Wrong PIN.", pin: { step: "enter", left: 2 } }));
    assert.deepEqual(res, { ok: false, error: "Wrong PIN.", pin: { step: "enter", left: 2 } });
    assert.equal(w.rows.length, 0);
  });
  it("hands over nothing to sign if it can't be written down", async () => {
    assert.equal((await start({ ...world(), broken: true })).ok, false);
  });
  it("explains Relay's refusals in plain words", async () => {
    const fail = async (code: string) => ((await start(world(), {}, async () => Promise.reject(new RelayError(code)))) as Any).error;
    assert.match(await fail("CHAIN_DISABLED"), /Try another/);
    assert.match(await fail("AMOUNT_TOO_LOW"), /too little/);
    assert.doesNotMatch(await fail("SOMETHING_NEW"), /SOMETHING/);
  });
  it("prices an amount without an address", async () => {
    assert.deepEqual(await withdrawPrice({ price: async () => answer() }, "base", 2000), { ok: true, arriveMicros: 19_940_000, seconds: 1 });
    assert.equal((await withdrawPrice({ price: async () => answer() }, "base", 100)).ok, false);
    assert.equal((await withdrawPrice({ price: async () => ({}) }, "base", 2000)).ok, false);
  });
});

describe("when Rivaly pays the fee on a withdrawal", () => {
  /** Relay covers it only when asked to. */
  const covering = async (b: unknown) => {
    const a = answer();
    if ((b as Any).subsidizeFees) {
      a.details.currencyOut.amount = "20000000";
      a.protocol.v2.orderData.output.payments[0].minimumAmount = "19900000";
    }
    return a;
  };
  const startFree = (quote: (b: unknown) => Promise<unknown>, free = true, shownMicros = 20_000_000) => startWithdrawal(fakeDb(world()), { quote }, me, { ...input, shownMicros }, prepare, free);

  it("shows that all of it arrives", async () => {
    const free = await withdrawPrice({ price: covering }, "base", 2000, true);
    assert.ok(free.ok && free.arriveMicros === 20_000_000);
    const paid = await withdrawPrice({ price: covering }, "base", 2000);
    assert.ok(paid.ok && paid.arriveMicros === 19_940_000);
    assert.equal((await startFree(covering)).ok, true);
  });
  it("isn't asked for above $500", async () => {
    const asked: Any[] = [];
    await withdrawPrice({ price: async (b) => (asked.push(b), {}) }, "base", 50_001, true);
    assert.equal(asked.length, 1);
    assert.equal("subsidizeFees" in asked[0], false);
  });
  it("falls back to the real price when Relay won't cover it", async () => {
    const res = await withdrawPrice({ price: async (b) => ((b as Any).subsidizeFees ? Promise.reject(new RelayError("NO_FUNDS")) : answer()) }, "base", 2000, true);
    assert.ok(res.ok && res.arriveMicros === 19_940_000);
  });
  it("sends nothing if it was shown as free and no longer is", async () => {
    let prepared = false;
    const res = await startWithdrawal(fakeDb(world()), { quote: covering }, me, { ...input, shownMicros: 20_000_000 }, async (...a) => ((prepared = true), prepare(...a)), false);
    assert.match((res as Any).error, /price just changed/);
    assert.equal(prepared, false);
  });
  it("covers five a day for each person, not counting any that never left", async () => {
    const row = (hours: number, state = "arrived", user_id = "ada") => ({ user_id, state, sent_at: new Date(NOW - hours * 3_600_000).toISOString() });
    const left = (rows: Row[], broken = false) => freeLeft(fakeDb({ rows, jobs: [], broken }), "ada", NOW);
    const four = [1, 2, 3, 4].map((h) => row(h));
    assert.equal(await left(four), true);
    assert.equal(await left([...four, row(5)]), false);
    assert.equal(await left([...four, row(25)]), true);
    assert.equal(await left([...four, row(5, "stopped"), row(5, "arrived", "bob")]), true);
    assert.equal(await left([], true), false);
  });
});

type Submit = Parameters<typeof sendWithdrawal>[4];
const sigs = { send: "0x01" } as const;
const send = (w: World, submit: Submit, draft: unknown = draftFor(PAY_TO), who: Parameters<typeof sendWithdrawal>[1] = me) => sendWithdrawal(fakeDb(w), who, draft, sigs, submit, NOW);
async function ready() {
  const w = world();
  await start(w);
  return w;
}

describe("sending it", () => {
  it("goes once", async () => {
    const w = await ready();
    let sent = 0;
    const submit: Submit = async () => (sent++, { ok: true, txHash: "0xabc" });
    const res = await send(w, submit);
    assert.ok(res.ok);
    assert.equal(res.withdrawal.state, "moving");
    assert.equal(res.withdrawal.to, THEIRS);
    assert.deepEqual([w.rows[0].state, w.rows[0].tx_hash, w.rows[0].send_key], ["sent", "0xabc", KEY]);
    assert.equal((await send(w, submit)).ok, false);
    assert.equal(sent, 1);
  });
  it("never submits a draft it didn't prepare for this person", async () => {
    const never: Submit = async () => assert.fail("submitted");
    assert.equal((await send(await ready(), never, draftFor(OTHER))).ok, false);
    assert.equal((await send(await ready(), never, draftFor(PAY_TO, 3000))).ok, false);
    assert.equal((await send(await ready(), never, null)).ok, false);
    assert.equal((await send(await ready(), never, draftFor(PAY_TO), { userId: "bob", wallet: ME })).ok, false);
  });
  it("keeps following one that's still confirming", async () => {
    const w = await ready();
    assert.equal((await send(w, async () => ({ ok: false, pending: true, error: "" }))).ok, true);
    assert.equal(w.rows[0].state, "sending");
  });
  it("goes back to the start when nothing was sent", async () => {
    const w = await ready();
    const res = await send(w, async () => ({ ok: false, error: "No." }));
    assert.deepEqual(res, { ok: false, error: "No." });
    assert.deepEqual([w.rows[0].state, w.rows[0].sent_at], ["ready", null]);
  });
  it("says nothing was sent after a crash only when the queue never got it", async () => {
    const crash: Submit = async () => Promise.reject(new Error("down"));
    assert.equal((await send(await ready(), crash)).ok, false);
    const w = await ready();
    w.jobs.push({ idempotency_key: KEY, status: "queued" });
    assert.equal((await send(w, crash)).ok, true);
    assert.equal(w.rows[0].state, "sending");
  });
});

const relays = (status: string, data: Row = {}, over: Row = {}) => ({
  requests: [{ id: `0x${"ab".repeat(32)}`, status, recipient: THEIRS.toLowerCase(), depositAddress: { address: PAY_TO.toLowerCase(), type: "strict" }, createdAt: new Date(NOW).toISOString(), data: { inTxs: [{}], outTxs: [], ...data }, ...over }],
});
const paid = { outTxs: [{ chainId: 8453 }], route: { actual: { destination: { outputCurrency: { currency: { chainId: 8453, address: base.usdc }, amount: "19939000" } } } } };
async function sentWorld(state = "sent", minutes = 1) {
  const w = await ready();
  Object.assign(w.rows[0], { state, send_key: KEY, sent_at: new Date(NOW - minutes * 60_000).toISOString() });
  return w;
}
const look = (w: World, requests: () => Promise<unknown>) => withdrawalsOf(fakeDb(w), { requests }, me, NOW);
const nothing = async () => ({ requests: [] });

describe("following it", () => {
  it("is on its way, then late, until Relay says otherwise", async () => {
    assert.equal((await look(await sentWorld(), nothing))![0].state, "moving");
    assert.equal((await look(await sentWorld("sent", 11), nothing))![0].state, "late");
    assert.equal((await look(await sentWorld(), async () => relays("pending")))![0].state, "moving");
    assert.equal((await look(await sentWorld(), async () => relays("failure")))![0].state, "late");
  });
  it("has arrived only once it was paid out on the right network", async () => {
    const w = await sentWorld();
    const [d] = (await look(w, async () => relays("success", paid)))!;
    assert.deepEqual([d.state, d.arriveMicros], ["arrived", 19_939_000]);
    assert.equal(w.rows[0].state, "arrived");
    assert.equal((await look(await sentWorld(), async () => relays("success", { outTxs: [{ chainId: 1 }] })))![0].state, "moving");
  });
  it("ignores someone else's payment and someone else's request", async () => {
    assert.equal((await look(await sentWorld(), async () => relays("success", paid, { recipient: OTHER })))![0].state, "moving");
    assert.equal((await look(await sentWorld(), async () => relays("success", paid, { depositAddress: { address: OTHER } })))![0].state, "moving");
    const both = { requests: [...relays("refund").requests, ...relays("success", paid).requests] };
    const seen = readWithdrawal(both, { payTo: PAY_TO, network: base, recipient: THEIRS, startedAt: NOW }, NOW);
    assert.equal(seen?.state, "arrived");
  });
  it("tells sent back from stuck", async () => {
    assert.equal((await look(await sentWorld(), async () => relays("refund")))![0].state, "refunded");
    const w = await sentWorld();
    const [d] = (await look(w, async () => relays("failure", { refundFailReason: "MANUAL_ACTION_REQUIRED" })))!;
    assert.deepEqual([d.state, d.reference], ["failed", `0x${"ab".repeat(32)}`]);
    // Support sorted it out later.
    assert.equal((await look(w, async () => relays("refund")))![0].state, "refunded");
  });
  it("says it never left only when the queue says so", async () => {
    const w = await sentWorld("sending");
    w.jobs.push({ idempotency_key: KEY, status: "sent" });
    assert.equal((await look(w, nothing))![0].state, "moving");
    w.jobs[0].status = "reverted";
    assert.equal((await look(w, nothing))![0].state, "stopped");
    assert.equal((await look(await sentWorld("sending"), nothing))![0].state, "moving");
    assert.equal((await look(await sentWorld("sending", 16), nothing))![0].state, "stopped");
    assert.equal((await look(await sentWorld("sent", 16), nothing))![0].state, "late");
  });
  it("doesn't read Relay or the database being down as an ending", async () => {
    assert.equal((await look(await sentWorld("sending", 16), async () => Promise.reject(new RelayError("NO_ANSWER"))))![0].state, "late");
    assert.equal(await look({ ...world(), broken: true }, nothing), null);
  });
  it("shows finished ones for a day and unsent ones never", async () => {
    assert.equal((await look(await sentWorld("arrived", 60), nothing))!.length, 1);
    assert.equal((await look(await sentWorld("arrived", 1500), nothing))!.length, 0);
    assert.equal((await look(await ready(), nothing))!.length, 0);
  });
});

describe("the two switches", () => {
  const db = (flags: Record<string, boolean>, broken = false) =>
    ({
      from: (table: string) => ({
        select: () => ({
          in: async () => ({ data: Object.entries(flags).map(([key, enabled]) => ({ key, enabled })), error: null }),
          eq: (_: string, id: string) => ({ maybeSingle: async () => (broken ? { data: null, error: { message: "down" } } : { data: table === "admins" && id === "boss" ? { user_id: id } : null, error: null }) }),
        }),
      }),
    }) as Any;
  const read = (flags: Record<string, boolean>, who: string | null = "ada", broken = false) => relaySwitches(db(flags, broken), who);
  const OFF = { deposits: false, withdrawals: false };
  const ON = { deposits: true, withdrawals: true };
  it("can be on for admins alone", async () => {
    assert.deepEqual(await read({ relay_admins: true }, "boss"), ON);
    assert.deepEqual(await read({ relay_admins: true }, "ada"), OFF);
    assert.deepEqual(await read({ relay_admins: true }, null), OFF);
    assert.deepEqual(await read({ relay_admins: false }, "boss"), OFF);
    assert.deepEqual(await read({ relay_admins: true, money_paused: true }, "boss"), OFF);
    assert.deepEqual(await read({ relay_admins: true }, "boss", true), OFF);
  });
  it("keep working for everyone while admins have the rest", async () => {
    assert.deepEqual(await read({ relay_admins: true, relay_deposits: true }, "ada"), { deposits: true, withdrawals: false });
    assert.deepEqual(await read({ relay_admins: true, relay_deposits: true }, "boss"), ON);
  });
  it("work on their own, and both stop when money is paused", async () => {
    assert.deepEqual(await read({ relay_withdrawals: true }), { deposits: false, withdrawals: true });
    assert.deepEqual(await read({ relay_deposits: true }), { deposits: true, withdrawals: false });
    assert.deepEqual(await read({ relay_deposits: true, relay_withdrawals: true, money_paused: true }), { deposits: false, withdrawals: false });
    assert.deepEqual(await read({}), { deposits: false, withdrawals: false });
  });
});
