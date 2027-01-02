import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ELYSIUM_CHAIN_ID, ELYSIUM_USDC, priceBody, quoteBody, readDeposits, readPrice, readQuote, RelayMismatch } from "./check.ts";
import { RelayError, type RelayApi } from "./api.ts";
import { relayAddress, relayDepositsOf, relayFits, relayFlagOn, relayFree, relayPrices } from "./flow.ts";
import { RELAY_NETWORKS, ROUTE_NETWORK, type RelayNetwork } from "./networks.ts";

const ME = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const OTHER = "0x000000000000000000000000000000000000dEaD";
const DEPOSIT = "0x856533b33e4526ca3df3b4df4205955056d9d3f0";
const SOL_DEPOSIT = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const SOL_WALLET = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const base = ROUTE_NETWORK.evm;
const { solana } = ROUTE_NETWORK;
const id = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
/** A quote shaped like Relay's /quote/v3 answer: $20 in, $19.97 out. */
function answer(network: RelayNetwork = base, address = DEPOSIT) {
  return {
    steps: [{ id: "deposit", kind: "transaction", depositAddress: { address, type: "open" } }],
    details: {
      recipient: ME.toLowerCase(),
      currencyIn: { currency: { chainId: network.chainId, address: network.route === "evm" ? network.usdc.toLowerCase() : network.usdc }, amount: `20${"0".repeat(network.decimals)}` },
      currencyOut: { currency: { chainId: ELYSIUM_CHAIN_ID, address: ELYSIUM_USDC.toLowerCase() }, amount: "19972047" },
      timeEstimate: 1,
    },
    protocol: { v2: { orderData: { output: { chainId: "elysium", payments: [{ recipient: ME, currency: ELYSIUM_USDC.toLowerCase() }], calls: [] as unknown[] } } } },
  };
}
const request = { route: "evm", recipient: ME, recovery: ME } as const;

describe("asking Relay for a quote", () => {
  it("names Elysium's USDC, this wallet, and refunds to the sender", () => {
    const b = quoteBody(request);
    assert.equal(b.destinationChainId, 99_901);
    assert.equal(b.destinationCurrency, "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65");
    assert.equal(b.recipient, ME);
    assert.equal(b.amount, "20000000");
    assert.equal(b.useDepositAddress, true);
    assert.equal(b.refundTo, "0x0000000000000000000000000000000000000000");
    assert.equal(quoteBody({ ...request, route: "solana", recovery: null }).refundTo, "11111111111111111111111111111111");
    assert.equal("recoveryAddress" in quoteBody({ ...request, recovery: null }), false);
  });
});

describe("checking Relay's quote", () => {
  it("reads a good one", () => {
    assert.deepEqual(readQuote(answer(), request), { route: "evm", address: DEPOSIT, arriveMicros: 19_972_047, seconds: 1 });
    assert.equal(readQuote(answer(solana, SOL_DEPOSIT), { ...request, route: "solana" }).address, SOL_DEPOSIT);
  });

  const wrong: [string, (a: ReturnType<typeof answer>) => void][] = [
    ["another recipient", (a) => (a.details.recipient = OTHER)],
    ["another sending network", (a) => (a.details.currencyIn.currency.chainId = 1)],
    ["another sending token", (a) => (a.details.currencyIn.currency.address = OTHER)],
    ["another amount", (a) => (a.details.currencyIn.amount = "30000000")],
    ["another destination network", (a) => (a.details.currencyOut.currency.chainId = 8453)],
    ["another destination token", (a) => (a.details.currencyOut.currency.address = OTHER)],
    ["more out than in", (a) => (a.details.currencyOut.amount = "20000001")],
    ["nothing out", (a) => (a.details.currencyOut.amount = "0")],
    ["an unreadable amount", (a) => (a.details.currencyOut.amount = "19.97")],
    ["a fee over a tenth", (a) => (a.details.currencyOut.amount = "17900000")],
    ["an order paying someone else", (a) => (a.protocol.v2.orderData.output.payments[0].recipient = OTHER)],
    ["an order paying someone else as well", (a) => a.protocol.v2.orderData.output.payments.push({ recipient: OTHER, currency: ELYSIUM_USDC })],
    ["an order in another token", (a) => (a.protocol.v2.orderData.output.payments[0].currency = OTHER)],
    ["an order on another network", (a) => (a.protocol.v2.orderData.output.chainId = "base")],
    ["an order that calls a contract", (a) => a.protocol.v2.orderData.output.calls.push({})],
    ["no order", (a) => (a.protocol = {} as Any)],
    ["no payments", (a) => (a.protocol.v2.orderData.output.payments = [])],
    ["an extra step", (a) => a.steps.push(a.steps[0])],
    ["no deposit address", (a) => (a.steps[0].depositAddress = {} as Any)],
    ["a one-use address", (a) => (a.steps[0].depositAddress.type = "strict")],
    ["a malformed address", (a) => (a.steps[0].depositAddress.address = "0x1234")],
    ["the zero address", (a) => (a.steps[0].depositAddress.address = "0x0000000000000000000000000000000000000000")],
    ["the wallet's own address", (a) => (a.steps[0].depositAddress.address = ME)],
    ["the token's address", (a) => (a.steps[0].depositAddress.address = base.usdc)],
    ["a Solana address for Base", (a) => (a.steps[0].depositAddress.address = SOL_DEPOSIT)],
  ];
  for (const [name, change] of wrong) {
    it(`refuses ${name}`, () => {
      const a = answer();
      change(a);
      assert.throws(() => readQuote(a, request), RelayMismatch);
    });
  }
  it("refuses an empty or odd answer", () => {
    for (const raw of [null, undefined, "", [], {}, { details: null }]) assert.throws(() => readQuote(raw, request), RelayMismatch);
  });
  it("refuses a Solana token that differs only in letter case", () => {
    const a = answer(solana, SOL_DEPOSIT);
    a.details.currencyIn.currency.address = solana.usdc.toLowerCase();
    assert.throws(() => readQuote(a, { ...request, route: "solana" }), RelayMismatch);
  });
});

const NOW = Date.parse("2026-12-26T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
function sent(status: string, extra: Record<string, unknown> = {}, minutes = 1, n = 1) {
  return {
    id: id(n),
    status,
    recipient: ME.toLowerCase(),
    depositAddress: { address: DEPOSIT, type: "open" },
    createdAt: ago(minutes),
    updatedAt: ago(minutes),
    data: { inTxs: [{ chainId: 8453, timestamp: (NOW - minutes * 60_000) / 1000 }], outTxs: [], refundFailReason: null, ...extra },
  };
}
const filled = { outTxs: [{ chainId: ELYSIUM_CHAIN_ID }] };
const states = (...requests: unknown[]) => readDeposits({ requests }, "evm", DEPOSIT, ME, NOW).map((d) => d.state);

describe("following a deposit", () => {
  it("is moving while Relay works on it, and late after ten minutes", () => {
    for (const s of ["depositing", "pending", "submitted"]) {
      assert.deepEqual(states(sent(s)), ["moving"]);
      assert.deepEqual(states(sent(s, {}, 11)), ["late"]);
    }
  });
  it("shows nothing until money is sent", () => {
    assert.deepEqual(states(sent("waiting", { inTxs: [] })), []);
    assert.deepEqual(states(sent("waiting")), ["moving"]);
  });
  it("has arrived only once it was paid out on Elysium", () => {
    assert.deepEqual(states(sent("success", filled)), ["arrived"]);
    assert.deepEqual(states(sent("success")), ["moving"]);
    assert.deepEqual(states(sent("success", { outTxs: [{ chainId: 8453 }] })), ["moving"]);
  });
  it("reads the amount only in Elysium's USDC", () => {
    const route = (chainId: number) => ({ route: { actual: { destination: { outputCurrency: { currency: { chainId, address: ELYSIUM_USDC }, amount: "19972047" } } } } });
    const amount = (chainId: number) => readDeposits({ requests: [sent("success", { ...filled, ...route(chainId) })] }, "evm", DEPOSIT, ME, NOW)[0].arrivedMicros;
    assert.equal(amount(ELYSIUM_CHAIN_ID), 19_972_047);
    assert.equal(amount(8453), null);
  });
  it("tells a refund, a retry and a real failure apart", () => {
    assert.deepEqual(states(sent("refund")), ["refunded"]);
    assert.deepEqual(states(sent("failure")), ["late"]);
    assert.deepEqual(states(sent("failure", { refundFailReason: "REFUND_RECIPIENT_IS_VASP" })), ["failed"]);
  });
  it("follows a payment sent on another network of the same kind", () => {
    assert.deepEqual(states(sent("pending", { inTxs: [{ chainId: 56, timestamp: NOW / 1000 }] })), ["moving"]);
  });
  it("drops other people's, other addresses', and unknown ones", () => {
    assert.deepEqual(states({ ...sent("success", filled), recipient: OTHER }), []);
    assert.deepEqual(states({ ...sent("success", filled), depositAddress: { address: OTHER } }), []);
    assert.deepEqual(states({ ...sent("success", filled), id: "<script>" }), []);
    assert.deepEqual(states(sent("something_new")), []);
    assert.deepEqual(readDeposits(null, "evm", DEPOSIT, ME, NOW), []);
  });
});

// ── With an account ───────────────────────────────────────────────────

interface World {
  profile: Record<string, unknown> | null;
  restricted?: boolean;
  flags?: { key: string; enabled: boolean }[] | "broken";
  rows: Record<string, unknown>[];
}
/** Just enough of the database: profiles, flags and saved addresses. */
function fakeDb(w: World) {
  const query = (table: string) => {
    const where: [string, unknown][] = [];
    const nulls: string[] = [];
    let write: Record<string, unknown> | null = null;
    const rows = () => (table === "profiles" ? (w.profile ? [w.profile] : []) : w.rows).filter((r) => where.every(([k, v]) => r[k] === v) && nulls.every((k) => r[k] == null));
    const run = () => {
      if (table === "feature_flags") return w.flags === "broken" ? { data: null, error: { message: "down" } } : { data: w.flags ?? [], error: null };
      const found = rows();
      if (write) found.forEach((r) => Object.assign(r, write));
      return { data: found, error: null };
    };
    const q = {
      select: () => q,
      in: () => q,
      gte: () => q,
      order: () => q,
      limit: () => q,
      eq: (k: string, v: unknown) => (where.push([k, v]), q),
      is: (k: string, v: null) => (nulls.push(k), assert.equal(v, null), q),
      match: (m: Record<string, unknown>) => (where.push(...Object.entries(m)), q),
      update: (v: Record<string, unknown>) => ((write = v), q),
      upsert: async (v: Record<string, unknown>) => {
        if (!w.rows.some((r) => r.user_id === v.user_id && r.route === v.route && r.recipient === v.recipient)) w.rows.push({ ...v });
        return { error: null };
      },
      maybeSingle: async () => ({ data: run().data?.[0] ?? null, error: null }),
      then: (done: (v: unknown) => unknown) => Promise.resolve(run()).then(done),
    };
    return q;
  };
  return { from: query, rpc: async () => ({ data: w.restricted ?? false, error: null }) } as unknown as Parameters<typeof relayAddress>[0];
}
function fakeApi(over: Partial<RelayApi> = {}): RelayApi & { asked: Record<string, unknown>[] } {
  const asked: Record<string, unknown>[] = [];
  return { asked, quote: async (b) => (asked.push(b as Record<string, unknown>), answer()), requests: async () => ({ requests: [] }), price: async () => ({}), ...over };
}
const world = (): World => ({ profile: { id: "ada", evm_wallet_address: ME, dynamic_wallet_address: SOL_WALLET }, rows: [] });

const ask = (w: World, api: RelayApi, route: unknown = "evm", now = NOW) => relayAddress(fakeDb(w), api, "ada", route, now);

describe("getting an address", () => {
  it("always delivers to the account's own wallet", async () => {
    const w = world();
    const api = fakeApi();
    assert.equal((await ask(w, api)).ok, true);
    assert.equal(api.asked[0].recipient, ME);
    assert.equal(api.asked[0].recoveryAddress, ME);
    assert.equal(w.rows[0].recipient, ME);
  });
  it("saves nothing when Relay names someone else", async () => {
    const w = world();
    const bad = answer();
    bad.details.recipient = OTHER;
    assert.equal((await ask(w, fakeApi({ quote: async () => bad }))).ok, false);
    assert.equal(w.rows.length, 0);
  });
  it("shows a fresh one again without asking Relay", async () => {
    const w = world();
    const api = fakeApi();
    await ask(w, api);
    const again = await ask(w, api, "evm", NOW + 60_000);
    assert.ok(again.ok);
    assert.equal(again.quote.address, DEPOSIT);
    assert.equal(api.asked.length, 1);
  });
  it("keeps the first address and updates the price", async () => {
    const w = world();
    await ask(w, fakeApi());
    const later = answer(base, "0x1111111111111111111111111111111111111111");
    later.details.currencyOut.amount = "19900000";
    const res = await ask(w, fakeApi({ quote: async () => later }), "evm", NOW + 11 * 60_000);
    assert.ok(res.ok);
    assert.equal(res.quote.address, DEPOSIT);
    assert.equal(res.quote.arriveMicros, 19_900_000);
    assert.equal(w.rows.length, 1);
  });
  it("gives a new address when the account's wallet has changed", async () => {
    const w = world();
    w.rows.push({ user_id: "ada", route: "evm", recipient: OTHER, deposit_address: "0x2222222222222222222222222222222222222222", quoted_at: ago(1) });
    const res = await ask(w, fakeApi());
    assert.ok(res.ok);
    assert.equal(res.quote.address, DEPOSIT);
  });
  it("replaces a retired address, never shows it, and still follows it", async () => {
    const OLD = "0x3333333333333333333333333333333333333333";
    const w = world();
    w.rows.push({ user_id: "ada", route: "evm", recipient: ME, deposit_address: OLD, quoted_at: ago(1), arrive_micros: 1, seconds: 1, retired: [OLD] });
    const offeredAgain = await ask(w, fakeApi({ quote: async () => answer(base, OLD) }));
    assert.equal(offeredAgain.ok, false);
    const api = fakeApi();
    const res = await ask(w, api);
    assert.ok(res.ok);
    assert.equal(res.quote.address, DEPOSIT);
    const again = await ask(w, api, "evm", NOW + 60_000);
    assert.ok(again.ok);
    assert.equal(again.quote.address, DEPOSIT);
    assert.equal(api.asked.length, 1);
    assert.equal(w.rows.length, 1);
    const followed: string[] = [];
    await relayDepositsOf(fakeDb(w), fakeApi({ requests: async (a) => (followed.push(a), { requests: [] }) }), "ada", NOW);
    assert.deepEqual(followed.sort(), [OLD, DEPOSIT].sort());
  });
  it("shows nothing when Relay has no new address to replace a retired one", async () => {
    const w = world();
    w.rows.push({ user_id: "ada", route: "evm", recipient: ME, deposit_address: OTHER, quoted_at: ago(1), retired: [OTHER] });
    assert.equal((await ask(w, fakeApi({ quote: async () => Promise.reject(new RelayError("NO_ANSWER")) }))).ok, false);
  });
  it("keeps Solana apart, and recovers to the person's Solana wallet", async () => {
    const w = world();
    await ask(w, fakeApi());
    const asked: Any[] = [];
    const res = await ask(w, fakeApi({ quote: async (b) => (asked.push(b), answer(solana, SOL_DEPOSIT)) }), "solana");
    assert.ok(res.ok);
    assert.equal(res.quote.address, SOL_DEPOSIT);
    assert.equal(asked[0].recoveryAddress, SOL_WALLET);
    assert.equal(w.rows.length, 2);
  });
  it("refuses an odd network before asking Relay", async () => {
    const api = fakeApi();
    for (const route of ["elysium", "base", null, undefined, {}, 1]) assert.equal((await relayAddress(fakeDb(world()), api, "ada", route)).ok, false);
    assert.equal(api.asked.length, 0);
  });
  it("refuses a suspended account, and one with no wallet", async () => {
    const api = fakeApi();
    assert.equal((await ask({ ...world(), restricted: true }, api)).ok, false);
    assert.equal((await ask({ ...world(), profile: { id: "ada", evm_wallet_address: null } }, api)).ok, false);
    assert.equal(api.asked.length, 0);
  });
  it("explains Relay's refusals in plain words", async () => {
    const fail = (code: string) => ask(world(), fakeApi({ quote: async () => Promise.reject(new RelayError(code)) }));
    const off = await fail("CHAIN_DISABLED");
    assert.ok(!off.ok && /another network/.test(off.error));
    const odd = await fail("SOMETHING_NEW");
    assert.ok(!odd.ok && !/SOMETHING/.test(odd.error));
  });
});

describe("when Rivaly pays the fee", () => {
  const FREE = "0x4444444444444444444444444444444444444444";
  /** Relay covers it only when asked to. */
  const covering = (amount = "20000000"): RelayApi["quote"] => async (b) => {
    const paid = (b as Any).subsidizeFees === true;
    const a = answer(base, paid ? FREE : DEPOSIT);
    if (paid) a.details.currencyOut.amount = amount;
    return a;
  };
  const get = (w: World, quote: RelayApi["quote"], free = true, now = NOW) => relayAddress(fakeDb(w), fakeApi({ quote }), "ada", "evm", now, free);

  it("asks Relay to cover it only then, with a cap", async () => {
    assert.equal("subsidizeFees" in quoteBody(request), false);
    assert.equal("subsidizeFees" in priceBody(base), false);
    const b = quoteBody({ ...request, free: true }) as Any;
    assert.deepEqual([b.subsidizeFees, b.maxSubsidizationAmount], [true, "1250000"]);
  });
  it("never shows the ordinary address as free, and goes back to it when the switch is off", async () => {
    const w = world();
    const before = await get(w, covering(), false);
    assert.ok(before.ok && before.quote.address === DEPOSIT && before.quote.arriveMicros === 19_972_047);
    const on = await get(w, covering());
    assert.ok(on.ok && on.quote.address === FREE && on.quote.arriveMicros === 20_000_000);
    const off = await get(w, covering(), false);
    assert.ok(off.ok && off.quote.address === DEPOSIT && off.quote.arriveMicros === 19_972_047);
    assert.equal(w.rows.length, 1);
  });
  it("keeps the first free address for good", async () => {
    const w = world();
    await get(w, covering());
    const other = answer(base, "0x5555555555555555555555555555555555555555");
    other.details.currencyOut.amount = "20000000";
    const res = await get(w, async () => other, true, NOW + 11 * 60_000);
    assert.ok(res.ok && res.quote.address === FREE);
  });
  it("shows the ordinary address and its real price when Relay won't cover it", async () => {
    const refuses: RelayApi["quote"] = async (b) => ((b as Any).subsidizeFees ? Promise.reject(new RelayError("NO_FUNDS")) : answer());
    for (const quote of [refuses, covering("19972047")]) {
      const res = await get(world(), quote);
      assert.ok(res.ok && res.quote.address === DEPOSIT && res.quote.arriveMicros === 19_972_047);
    }
  });
  it("never claims more arrives than was sent, and refuses a wild answer", async () => {
    const res = await get(world(), covering("20010000"));
    assert.ok(res.ok && res.quote.arriveMicros === 20_000_000);
    const wild = answer();
    wild.details.currencyOut.amount = "21000000";
    assert.throws(() => readQuote(wild, { ...request, free: true }), RelayMismatch);
    wild.details.currencyOut.amount = "20010000";
    assert.throws(() => readQuote(wild, request), RelayMismatch);
  });
  it("follows money sent to either address", async () => {
    const w = world();
    await get(w, covering(), false);
    await get(w, covering());
    const asked: string[] = [];
    await relayDepositsOf(fakeDb(w), fakeApi({ requests: async (a) => (asked.push(a), { requests: [] }) }), "ada", NOW);
    assert.deepEqual(asked.sort(), [FREE, DEPOSIT].sort());
  });
  it("is on for everyone, or for admins alone, and off if it can't be read", async () => {
    const db = (flags: Record<string, boolean> | null) =>
      ({
        from: () => ({
          select: () => ({
            in: async () => (flags ? { data: Object.entries(flags).map(([key, enabled]) => ({ key, enabled })), error: null } : { data: null, error: {} }),
            eq: (_: string, who: string) => ({ maybeSingle: async () => ({ data: who === "boss" ? {} : null, error: null }) }),
          }),
        }),
      }) as Any;
    assert.equal(await relayFree(db({ relay_free: true }), "ada"), true);
    assert.equal(await relayFree(db({ relay_free_admins: true }), "ada"), false);
    assert.equal(await relayFree(db({ relay_free_admins: true }), "boss"), true);
    for (const flags of [{}, { relay_free: false, relay_free_admins: false }, null] as (Record<string, boolean> | null)[]) assert.equal(await relayFree(db(flags), "boss"), false);
    assert.equal(await relayFree(db({ relay_free: true }), null), false);
  });
});

describe("coming back to a deposit", () => {
  const saved = { user_id: "ada", route: "evm", recipient: ME, deposit_address: DEPOSIT, arrive_micros: 19_972_047, seconds: 1, quoted_at: ago(9000) };
  const see = (requests: () => Promise<unknown>) => relayDepositsOf(fakeDb({ ...world(), rows: [saved] }), fakeApi({ requests }), "ada", NOW);

  it("finds money sent to an address from days ago", async () => {
    assert.deepEqual((await see(async () => ({ requests: [sent("pending")] })))?.map((d) => d.state), ["moving"]);
  });
  it("hides finished deposits after a day and keeps failed ones", async () => {
    const d = await see(async () => ({ requests: [sent("success", filled, 1500), sent("failure", { refundFailReason: "MANUAL_ACTION_REQUIRED" }, 1500, 2)] }));
    assert.deepEqual(d?.map((x) => x.state), ["failed"]);
  });
  it("doesn't read Relay being down as nothing sent", async () => {
    assert.equal(await see(async () => Promise.reject(new RelayError("NO_ANSWER"))), null);
    assert.deepEqual(await see(async () => ({ requests: [] })), []);
  });
});

describe("prices by network", () => {
  it("asks in each network's own units and names no one's wallet", () => {
    const bnb = RELAY_NETWORKS.find((n) => n.id === "bnb")!;
    assert.equal(priceBody(bnb).amount, "20000000000000000000");
    assert.equal(priceBody(base).amount, "20000000");
    for (const n of RELAY_NETWORKS) {
      assert.equal(priceBody(n).recipient, "0x000000000000000000000000000000000000dEaD");
      // Without this the price leaves out what the address itself costs.
      assert.equal(priceBody(n).useDepositAddress, true);
    }
    assert.equal(readPrice(answer(bnb), bnb), 19_972_047);
    assert.throws(() => readPrice(answer(base), bnb), RelayMismatch);
  });
  it("leaves out a network it can't price, and shares one answer", async () => {
    let calls = 0;
    const api = {
      price: async (b: unknown) => {
        calls++;
        const n = RELAY_NETWORKS.find((x) => x.chainId === (b as { originChainId: number }).originChainId)!;
        if (n.id === "ethereum") throw new RelayError("NO_ANSWER");
        return answer(n);
      },
    };
    const [a, b] = await Promise.all([relayPrices(api, NOW), relayPrices(api, NOW)]);
    assert.equal(a.base, 19_972_047);
    assert.equal("ethereum" in a, false);
    assert.equal(a, b);
    assert.equal(calls, RELAY_NETWORKS.length);
    await relayPrices(api, NOW + 31_000);
    assert.equal(calls, RELAY_NETWORKS.length * 2);
  });
});

describe("the switch", () => {
  const flag = (flags: World["flags"]) => relayFlagOn(fakeDb({ ...world(), flags }), "ada");
  it("is on only when turned on and money isn't paused", async () => {
    assert.equal(await flag([{ key: "relay_deposits", enabled: true }, { key: "money_paused", enabled: false }]), true);
    assert.equal(await flag([{ key: "relay_deposits", enabled: true }, { key: "money_paused", enabled: true }]), false);
    assert.equal(await flag([{ key: "relay_deposits", enabled: false }]), false);
    assert.equal(await flag([]), false);
    assert.equal(await flag("broken"), false);
  });
  it("fits mainnet with Rivaly's USDC and nothing else", () => {
    const cfg = (chain: number, usdc: string) => ({ chain: { id: chain }, usdc }) as unknown as Parameters<typeof relayFits>[0];
    assert.equal(relayFits(cfg(99_901, ELYSIUM_USDC)), true);
    assert.equal(relayFits(cfg(99_801, ELYSIUM_USDC)), false);
    assert.equal(relayFits(cfg(99_901, OTHER)), false);
    assert.equal(relayFits(null), false);
  });
});
