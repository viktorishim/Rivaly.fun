// The $RIVALY holder check with real signatures. The small stand-in database
// follows the same rules as supabase/migrations/20261230200000_holder_wallets.sql.

import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { parseSiweMessage } from "viem/siwe";
import { HOLDER_MIN } from "../token.ts";
import { finishCheck, forgetWallet, holderCheckOn, readHolding, recheckCoins, startCheck, takeCoinOff, wearCoin, type Reader } from "./check.ts";

type Row = Record<string, unknown>;
const ORIGIN = "https://www.rivaly.fun";
const UNIT = BigInt(10) ** BigInt(18);
const [ANN, BEN] = ["ann", "ben"];
const wallet = privateKeyToAccount(generatePrivateKey());
const other = privateKeyToAccount(generatePrivateKey());
const annOwn = privateKeyToAccount(generatePrivateKey()).address;
const benOwn = privateKeyToAccount(generatePrivateKey());

let t: Record<string, Row[]>;
let balances: Map<string, bigint>;
let chainDown: boolean;
let dbDown: string | null;

function query(table: string) {
  let rows = t[table];
  let removing = false;
  let change: Row | null = null;
  const answer = () => {
    if (dbDown === table) return { data: null, error: { message: "down" } };
    if (removing) t[table] = t[table].filter((r) => !rows.includes(r));
    if (change) rows.forEach((r) => Object.assign(r, change));
    return { data: rows, error: null };
  };
  const q = {
    select: () => q,
    in: (c: string, v: unknown[]) => ((rows = rows.filter((r) => v.includes(r[c]))), q),
    eq: (c: string, v: unknown) => ((rows = rows.filter((r) => r[c] === v)), q),
    order: (c: string) => ((rows = [...rows].sort((a, b) => String(a[c]).localeCompare(String(b[c])))), q),
    limit: (n: number) => ((rows = rows.slice(0, n)), q),
    update: (r: Row) => ((change = r), q),
    delete: () => ((removing = true), q),
    upsert: async (r: Row) => ((t[table] = [...t[table].filter((x) => x.user_id !== r.user_id), r]), { error: null }),
    maybeSingle: async () => ({ ...answer(), data: dbDown === table ? null : (rows[0] ?? null) }),
    then: (done: (v: unknown) => unknown) => Promise.resolve(answer()).then(done),
  };
  return q;
}
const db = {
  from: query,
  rpc: async (_: string, { p_user, p_nonce }: { p_user: string; p_nonce: string }) => {
    const asked = t.holder_checks.find((r) => r.user_id === p_user && r.nonce === p_nonce);
    if (!asked) return { data: "expired", error: null };
    t.holder_checks = t.holder_checks.filter((r) => r !== asked);
    const taken = t.profiles.some((p) => p.id !== p_user && String(p.evm_wallet_address).toLowerCase() === asked.address) || t.holder_wallets.some((w) => w.user_id !== p_user && w.address === asked.address);
    if (taken) return { data: "taken", error: null };
    t.holder_wallets = [...t.holder_wallets.filter((w) => w.user_id !== p_user), { user_id: p_user, address: asked.address }];
    return { data: "linked", error: null };
  },
} as unknown as Parameters<typeof startCheck>[0];

const reader = {
  readContract: async ({ args }: { args: [string] }) => {
    if (chainDown) throw new Error("no answer");
    return balances.get(args[0].toLowerCase()) ?? BigInt(0);
  },
  verifyMessage: async () => {
    if (chainDown) throw new Error("no answer");
    return false;
  },
} as unknown as Reader;

const give = (address: string, whole: number) => balances.set(address.toLowerCase(), BigInt(whole) * UNIT);
const ask = async (user: string, address: string, now?: Date) => {
  const r = await startCheck(db, user, address, ORIGIN, now);
  assert.ok(r.ok);
  return r.message;
};
const holding = async (user: string) => {
  const r = await readHolding(db, reader, user);
  assert.ok(r.ok);
  return r;
};

beforeEach(() => {
  t = {
    profiles: [
      { id: ANN, username: "ann", evm_wallet_address: annOwn },
      { id: BEN, username: "ben", evm_wallet_address: benOwn.address },
    ],
    holder_checks: [],
    holder_wallets: [],
    holder_badges: [],
    feature_flags: [],
    admins: [{ user_id: ANN }],
  };
  balances = new Map();
  chainDown = false;
  dbDown = null;
});

describe("what someone holds", () => {
  it("counts their Rivaly wallet", async () => {
    give(annOwn, HOLDER_MIN);
    assert.deepEqual(await holding(ANN), { ok: true, holder: true, held: HOLDER_MIN, inRivaly: HOLDER_MIN, outside: null });
  });
  it("isn't enough one unit below the minimum", async () => {
    balances.set(annOwn.toLowerCase(), BigInt(HOLDER_MIN) * UNIT - BigInt(1));
    assert.equal((await holding(ANN)).holder, false);
  });
  it("adds the outside wallet, once even if it's the same one", async () => {
    give(annOwn, HOLDER_MIN / 2);
    t.holder_wallets = [{ user_id: ANN, address: annOwn.toLowerCase() }];
    assert.equal((await holding(ANN)).held, HOLDER_MIN / 2);
    give(wallet.address, HOLDER_MIN / 2);
    t.holder_wallets = [{ user_id: ANN, address: wallet.address.toLowerCase() }];
    assert.equal((await holding(ANN)).holder, true);
  });
  it("says it couldn't check, never that they hold nothing", async () => {
    chainDown = true;
    assert.equal((await readHolding(db, reader, ANN)).ok, false);
    chainDown = false;
    dbDown = "holder_wallets";
    assert.equal((await readHolding(db, reader, ANN)).ok, false);
  });
});

describe("showing another wallet is yours", () => {
  it("links the wallet that signed, and can remove it", async () => {
    give(wallet.address, HOLDER_MIN);
    const message = await ask(ANN, wallet.address);
    assert.deepEqual(await finishCheck(db, reader, ANN, await wallet.signMessage({ message })), { ok: true });
    assert.equal((await holding(ANN)).holder, true);
    await forgetWallet(db, ANN);
    assert.equal((await holding(ANN)).holder, false);
  });
  it("names the site, the account and a time limit in the message", async () => {
    const message = await ask(ANN, wallet.address);
    const m = parseSiweMessage(message);
    assert.equal(m.domain, "www.rivaly.fun");
    assert.equal(m.address, wallet.address);
    assert.match(m.statement!, /@ann on Rivaly/);
    assert.ok(m.expirationTime && m.nonce);
  });
  it("refuses a signature from a different wallet", async () => {
    const message = await ask(ANN, wallet.address);
    const r = await finishCheck(db, reader, ANN, await other.signMessage({ message }));
    assert.ok(!r.ok);
    assert.equal(t.holder_wallets.length, 0);
  });
  it("refuses a signature made for someone else's account", async () => {
    const forBen = await wallet.signMessage({ message: await ask(BEN, wallet.address) });
    await ask(ANN, wallet.address);
    assert.equal((await finishCheck(db, reader, ANN, forBen)).ok, false);
  });
  it("uses a signature once", async () => {
    const signature = await wallet.signMessage({ message: await ask(ANN, wallet.address) });
    assert.equal((await finishCheck(db, reader, ANN, signature)).ok, true);
    await forgetWallet(db, ANN);
    assert.equal((await finishCheck(db, reader, ANN, signature)).ok, false);
    await ask(ANN, wallet.address);
    assert.equal((await finishCheck(db, reader, ANN, signature)).ok, false);
  });
  it("refuses a late one", async () => {
    const message = await ask(ANN, wallet.address, new Date(Date.now() - 11 * 60_000));
    assert.equal((await finishCheck(db, reader, ANN, await wallet.signMessage({ message }))).ok, false);
  });
  it("won't count one wallet for two accounts", async () => {
    await finishCheck(db, reader, ANN, await wallet.signMessage({ message: await ask(ANN, wallet.address) }));
    const r = await finishCheck(db, reader, BEN, await wallet.signMessage({ message: await ask(BEN, wallet.address) }));
    assert.ok(!r.ok && /another Rivaly account/.test(r.error));
  });
  it("won't take another account's Rivaly wallet", async () => {
    const r = await finishCheck(db, reader, ANN, await benOwn.signMessage({ message: await ask(ANN, benOwn.address) }));
    assert.ok(!r.ok && /another Rivaly account/.test(r.error));
  });
  it("refuses nonsense", async () => {
    for (const bad of [null, "", "0x", "0xzz", `0x${"ab".repeat(6000)}`, { a: 1 }]) assert.equal((await finishCheck(db, reader, ANN, bad)).ok, false);
    for (const bad of [null, "0x12", "rivaly.eth", { a: 1 }]) assert.equal((await startCheck(db, ANN, bad, ORIGIN)).ok, false);
  });
});

describe("who sees it", () => {
  it("nobody until it's switched on, then admins, then everyone", async () => {
    assert.equal(await holderCheckOn(db, ANN), false);
    t.feature_flags = [{ key: "holder_check_admins", enabled: true }];
    assert.equal(await holderCheckOn(db, ANN), true);
    assert.equal(await holderCheckOn(db, BEN), false);
    assert.equal(await holderCheckOn(db, null), false);
    t.feature_flags = [{ key: "holder_check", enabled: true }];
    assert.equal(await holderCheckOn(db, null), true);
    dbDown = "feature_flags";
    assert.equal(await holderCheckOn(db, ANN), false);
  });
});

describe("wearing the coin", () => {
  const wearing = () => t.holder_badges.map((b) => b.user_id);

  it("goes on for a holder and comes off when they ask", async () => {
    give(annOwn, HOLDER_MIN);
    assert.deepEqual(await wearCoin(db, reader, ANN), { ok: true });
    assert.deepEqual(wearing(), [ANN]);
    assert.deepEqual(await takeCoinOff(db, ANN), { ok: true });
    assert.deepEqual(wearing(), []);
  });
  it("is refused without enough, and when the balance can't be read", async () => {
    give(annOwn, HOLDER_MIN - 1);
    assert.equal((await wearCoin(db, reader, ANN)).ok, false);
    chainDown = true;
    assert.equal((await wearCoin(db, reader, ANN)).ok, false);
    assert.deepEqual(wearing(), []);
  });
  it("comes off someone who sold, and stays on someone who didn't", async () => {
    give(annOwn, HOLDER_MIN);
    give(benOwn.address, HOLDER_MIN);
    await wearCoin(db, reader, ANN);
    await wearCoin(db, reader, BEN);
    give(benOwn.address, 5);
    assert.deepEqual(await recheckCoins(db, reader), { checked: 1, removed: 1, unread: 0 });
    assert.deepEqual(wearing(), [ANN]);
  });
  it("stays on everyone while balances can't be read", async () => {
    give(annOwn, HOLDER_MIN);
    await wearCoin(db, reader, ANN);
    chainDown = true;
    assert.deepEqual(await recheckCoins(db, reader), { checked: 0, removed: 0, unread: 1 });
    assert.deepEqual(wearing(), [ANN]);
  });
});
