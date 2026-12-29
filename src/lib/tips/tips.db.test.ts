// Tips against a real Postgres: the limits (also when many are sent at once),
// what happens when one lands or fails, who may write what, and held usernames.
//
// It creates and drops its own tables, so it only ever runs on a throwaway
// LOCAL database, and refuses any other host. Skipped unless both are set:
//   TIPS_TEST_DB   postgres://…@localhost:<port>/<db>
//   TIPS_TEST_PG   file URL of the `pg` package's entry (not a dependency of the app)

import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TIP_MAX_CENTS, TIP_MIN_CENTS, tipArrivesCents, tipFeeCents } from "./money.ts";

const DB = process.env.TIPS_TEST_DB;
const PG = process.env.TIPS_TEST_PG;
type Rows = { rows: Record<string, unknown>[] };
interface Client {
  query(sql: string, args?: unknown[]): Promise<Rows>;
  release(): void;
}
interface Pool {
  query(sql: string, args?: unknown[]): Promise<Rows>;
  connect(): Promise<Client>;
  end(): Promise<void>;
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const wallet = (n: number) => `0x${String(n).padStart(40, "0")}`;
const [A, B, C, ROOM] = [id(1), id(2), id(3), id(9)];

describe("tips in the database", { skip: (!DB || !PG) && "TIPS_TEST_DB not set" }, () => {
  let pool: Pool;
  let n = 0;
  const one = async (sql: string, args?: unknown[]) => (await pool.query(sql, args)).rows[0];
  const start = async (over: Partial<{ from: string; to: string; cents: number; fee: number; note: string | null; room: string | null; toWallet: string; key: string }> = {}) => {
    const cents = over.cents ?? 500;
    const from = over.from ?? A;
    const to = over.to ?? B;
    const key = over.key ?? `tip:${++n}`;
    await pool.query("select start_tip($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [
      from, to, wallet(Number(from.slice(-2))), over.toWallet ?? wallet(Number(to.slice(-2))), cents - (over.fee ?? tipFeeCents(cents)), over.fee ?? tipFeeCents(cents), over.note ?? null, over.room ?? null, 99901, key,
    ]);
    return key;
  };
  const queue = (key: string) => pool.query("insert into chain_txs (idempotency_key, kind) values ($1, 'tip')", [key]);
  const finish = (key: string, status: string) => pool.query("update chain_txs set status = $2, tx_hash = '0xabc' where idempotency_key = $1", [key, status]);
  /** Runs one statement the way a signed-in visitor's login would. */
  const asVisitor = async (sql: string, args: unknown[] = []) => {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('request.role', 'authenticated', true)");
      await c.query("set local role authenticated");
      return await c.query(sql, args);
    } finally {
      await c.query("rollback");
      c.release();
    }
  };

  before(async () => {
    assert.ok(["localhost", "127.0.0.1"].includes(new URL(DB!).hostname), "only a local throwaway database");
    const pg = (await import(PG!)) as { default: { Pool: new (o: object) => Pool } };
    pool = new pg.default.Pool({ connectionString: DB, max: 30 });
    await pool.query(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
        if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role bypassrls; end if;
      end $$;
      drop table if exists tips, tip_lookups, held_usernames, messages, entries, rooms, notifications, platform_events, chain_txs, feature_flags, profiles cascade;
      create schema if not exists auth;
      create or replace function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.role', true), '') $$;
      create or replace function active_chain_id() returns integer language sql stable as $$ select 99901 $$;
      create table profiles (id uuid primary key, username text unique not null, username_is_placeholder boolean not null default false, display_name text not null,
        avatar_url text, evm_wallet_address text, banned_at timestamptz, suspended_until timestamptz);
      create table feature_flags (key text primary key, enabled boolean not null default false, description text not null);
      create table rooms (id uuid primary key, status text not null default 'open', resolved_outcome text, chain_id integer not null default 99901);
      create table entries (room_id uuid references rooms(id), user_id uuid references profiles(id), side text, is_winner boolean, created_at timestamptz not null default now());
      create table messages (id uuid primary key default gen_random_uuid(), room_id uuid, user_id uuid, body text not null, hidden_at timestamptz, created_at timestamptz not null default now());
      create table notifications (id uuid primary key default gen_random_uuid(), user_id uuid, kind text not null, actor_id uuid, room_id uuid, data jsonb,
        constraint notifications_kind_check check (kind in ('follow')));
      create table platform_events (type text, user_id uuid, tx_signature text, amount_cents bigint, source text, status text, metadata jsonb);
      create table chain_txs (idempotency_key text unique, kind text, status text not null default 'queued', tx_hash text);
      grant usage on schema public, auth to anon, authenticated, service_role;
      grant select on all tables in schema public to authenticated;
      grant insert on messages to authenticated;
      grant update (username) on profiles to authenticated;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`);
    const read = (name: string) => readFileSync(new URL(`../../../supabase/migrations/${name}.sql`, import.meta.url), "utf8");
    const migration = read("20261226120000_tips") + read("20261227160000_tip_fee_inside");
    await pool.query(migration);
    await pool.query(migration); // running it twice is harmless
  });
  beforeEach(async () => {
    await pool.query("truncate tips, tip_lookups, held_usernames, messages, entries, rooms, notifications, platform_events, chain_txs, profiles cascade");
    for (const [p, name] of [[A, "kofi"], [B, "kelechi"], [C, "ada"]] as const)
      await pool.query("insert into profiles (id, username, display_name, evm_wallet_address) values ($1, $2, initcap($2), $3)", [p, name, wallet(Number(p.slice(-2)))]);
    await pool.query("insert into rooms (id) values ($1)", [ROOM]);
  });
  after(() => pool?.end());

  it("starts switched off", async () => {
    assert.deepEqual((await pool.query("select key, enabled from feature_flags order by key")).rows, [{ key: "tips", enabled: false }, { key: "tips_admins", enabled: false }]);
  });

  it("the fee is the app's own figure, for every amount", async () => {
    const all = Array.from({ length: TIP_MAX_CENTS - TIP_MIN_CENTS + 1 }, (_, i) => TIP_MIN_CENTS + i);
    await pool.query(`create function every_amount(cents bigint[], fees bigint[]) returns integer language plpgsql as $$
      declare n integer := 0; begin
        for i in 1..array_length(cents, 1) loop
          perform start_tip('${A}', '${B}', '${wallet(1)}', '${wallet(2)}', cents[i], fees[i], null, null, 99901, 'every:' || i);
          delete from tips; n := n + 1;
        end loop; return n; end $$`);
    try {
      assert.equal((await one("select every_amount($1, $2) as n", [all.map(tipArrivesCents), all.map(tipFeeCents)]))!.n, all.length);
    } finally {
      await pool.query("drop function every_amount(bigint[], bigint[])");
    }
    await assert.rejects(start({ fee: 0 }), /bad_fee/);
    await assert.rejects(start({ fee: 11 }), /bad_fee/);
  });

  it("refuses the wrong amount, yourself, and people who can't take part", async () => {
    await assert.rejects(start({ cents: 99 }), /too_small/);
    await assert.rejects(start({ cents: 10_001 }), /too_big/);
    await assert.rejects(start({ to: A }), /bad_person/);
    await assert.rejects(start({ toWallet: wallet(3) }), /wallet_changed/);
    await pool.query("update profiles set banned_at = now() where id = $1", [B]);
    await assert.rejects(start(), /cant_receive/);
    await pool.query("update profiles set banned_at = null, suspended_until = now() + interval '1 day' where id = $1", [B]);
    await assert.rejects(start(), /cant_receive/);
    await assert.rejects(start({ from: B, to: C }), /sender_restricted/);
  });

  it("holds the daily limit when many are sent at once", async () => {
    const tries = await Promise.allSettled(Array.from({ length: 12 }, () => start({ cents: 5_000 })));
    assert.equal(tries.filter((t) => t.status === "fulfilled").length, 4); // $200
    assert.equal((await one("select sum(amount_cents + fee_cents)::int as s from tips"))!.s, 20_000);
    await pool.query("update tips set created_at = now() - interval '25 hours'");
    await start({ cents: 5_000 });
  });

  it("no more than 20 a day, and failed ones don't count", async () => {
    const tries = await Promise.allSettled(Array.from({ length: 25 }, () => start({ cents: 100 })));
    assert.equal(tries.filter((t) => t.status === "fulfilled").length, 20);
    await pool.query("update tips set status = 'failed'");
    await start({ cents: 10_000 });
    // Trying costs us gas, so nobody can fail all day either.
    const more = await Promise.allSettled(Array.from({ length: 25 }, () => start({ cents: 100 }).then((key) => pool.query("update tips set status = 'failed' where queue_key = $1", [key]))));
    assert.equal((await one("select count(*)::int as n from tips"))!.n, 40);
    assert.ok(more.some((t) => t.status === "rejected"));
  });

  it("a failed tip the chain shows was paid is announced once", async () => {
    const key = await start();
    await queue(key);
    await finish(key, "cancelled");
    for (let i = 0; i < 2; i++) await pool.query("update tips set status = 'sent', tx_hash = '0xdef', sent_at = now() where status <> 'sent'");
    assert.equal((await pool.query("select 1 from notifications")).rows.length, 1);
    assert.equal((await one("select tx_signature from platform_events"))!.tx_signature, "0xdef");
  });

  it("one signature is one tip", async () => {
    await start({ key: "same" });
    await assert.rejects(start({ key: "same" }), /unique/);
  });

  it("landing tells the other person once, and logs the fee", async () => {
    const key = await start({ note: " good shout " });
    await queue(key);
    await finish(key, "sent");
    assert.equal((await pool.query("select 1 from notifications")).rows.length, 0);
    await finish(key, "confirmed");
    await finish(key, "confirmed");
    const told = (await pool.query("select user_id, kind, actor_id, data from notifications")).rows;
    assert.equal(told.length, 1);
    assert.equal(told[0].user_id, B);
    assert.equal(told[0].actor_id, A);
    const data = told[0].data as { amount: number; body: string; tipId: string };
    assert.deepEqual([data.amount, data.body], [490, "good shout"]);
    const row = (await one("select * from tips"))!;
    assert.deepEqual([row.status, row.tx_hash, row.id], ["sent", "0xabc", data.tipId]);
    const event = (await one("select * from platform_events"))!;
    assert.equal(event.type, "TIP_SENT");
    assert.equal((event.metadata as { fee_cents: number }).fee_cents, 10);
  });

  it("a refused one is failed and tells nobody", async () => {
    const key = await start();
    await queue(key);
    await finish(key, "reverted");
    assert.equal((await one("select status from tips"))!.status, "failed");
    assert.equal((await pool.query("select 1 from notifications")).rows.length, 0);
  });

  it("shows in the room only when both people are in it", async () => {
    let key = await start({ room: ROOM });
    await queue(key);
    await finish(key, "confirmed");
    assert.equal((await pool.query("select 1 from messages")).rows.length, 0);
    await pool.query("insert into entries (room_id, user_id, side) values ($1, $2, 'yes'), ($1, $3, 'no')", [ROOM, A, B]);
    key = await start({ room: ROOM, cents: 550 });
    await queue(key);
    await finish(key, "confirmed");
    const line = (await one("select * from messages"))!;
    assert.equal(line.body, "tipped Kelechi $5.39");
    assert.deepEqual(line.tip, { to: B, name: "Kelechi", amount: 539 });
  });

  it("a chat that refuses the line doesn't undo the tip or its notification", async () => {
    await pool.query("insert into entries (room_id, user_id, side) values ($1, $2, 'yes'), ($1, $3, 'no')", [ROOM, A, B]);
    await pool.query("create function refuse() returns trigger language plpgsql as $$ begin raise exception 'too fast'; end $$; create trigger refuse before insert on messages for each row execute function refuse()");
    try {
      const key = await start({ room: ROOM });
      await queue(key);
      await finish(key, "confirmed");
      assert.equal((await one("select status from tips where queue_key = $1", [key]))!.status, "sent");
      assert.equal((await pool.query("select 1 from notifications")).rows.length, 1);
    } finally {
      await pool.query("drop trigger refuse on messages; drop function refuse()");
    }
  });

  it("visitors can't fake a tip, read tips, or call the server's functions", async () => {
    await assert.rejects(asVisitor("insert into messages (room_id, user_id, body, tip) values ($1, $2, 'x', '{}')", [ROOM, A]), /not_allowed/);
    await asVisitor("insert into messages (room_id, user_id, body) values ($1, $2, 'x')", [ROOM, A]);
    for (const sql of ["select * from tips", "select * from held_usernames", `select tip_problem('${A}', '${B}', 500)`, `select * from tip_people('${A}')`, "update tips set status = 'sent'"])
      await assert.rejects(asVisitor(sql), /permission denied/, sql);
  });

  it("a tip line can still be hidden once enough people report it", async () => {
    await pool.query("insert into messages (room_id, user_id, body, tip) values ($1, $2, 'tipped Kelechi $5', '{}')", [ROOM, A]);
    // Reports hide a message through a function of the database's own, called by a visitor.
    await pool.query("create or replace function hide_all() returns void language sql security definer set search_path = public as $$ update messages set hidden_at = now() $$");
    try {
      await asVisitor("select hide_all()");
    } finally {
      await pool.query("drop function hide_all()");
    }
  });

  it("one account can look up 30 new people a day, however many it asks for at once", async () => {
    const people = Array.from({ length: 45 }, (_, i) => id(100 + i));
    for (const p of people) await pool.query("insert into profiles (id, username, display_name) values ($1, $2, 'x')", [p, `p${p.slice(-3)}`]);
    const ask = async (from: string, to: string) => (await one("select tip_lookup($1, $2) as ok", [from, to]))!.ok;
    const answers = await Promise.all(people.map((p) => ask(A, p)));
    assert.equal(answers.filter(Boolean).length, 30);
    const known = people[answers.indexOf(true)];
    assert.equal(await ask(A, known), true, "someone already looked up is free");
    assert.equal(await ask(B, people[44]), true, "each account has its own count");
    await pool.query("update tip_lookups set at = now() - interval '25 hours'");
    assert.equal(await ask(A, people[answers.indexOf(false)]), true);
    await assert.rejects(asVisitor(`select tip_lookup('${A}', '${B}')`), /permission denied/);
    await assert.rejects(asVisitor("select * from tip_lookups"), /permission denied/);
  });

  it("offers recent people first, with the score between you", async () => {
    await pool.query("update rooms set status = 'settled', resolved_outcome = 'yes'");
    await pool.query("insert into entries (room_id, user_id, side, is_winner, created_at) values ($1, $2, 'yes', true, now() - interval '2 days'), ($1, $3, 'no', false, now() - interval '2 days')", [ROOM, A, C]);
    const key = await start();
    await queue(key);
    await finish(key, "confirmed");
    const people = (await pool.query("select username, wins, losses from tip_people($1)", [A])).rows;
    assert.deepEqual(people, [{ username: "kelechi", wins: 0, losses: 0 }, { username: "ada", wins: 1, losses: 0 }]);
  });

  describe("usernames", () => {
    const rename = (who: string, name: string) => pool.query("update profiles set username = $2 where id = $1", [who, name]);
    it("a dropped name is kept for its owner for 30 days", async () => {
      await rename(B, "kelz");
      await assert.rejects(rename(C, "kelechi"), /duplicate/);
      await rename(B, "kelechi");
      await assert.rejects(rename(C, "kelz"), /duplicate/);
      await pool.query("update held_usernames set until = now() - interval '1 minute'");
      await rename(C, "kelz");
    });
    it("nobody can take a name in the instant it is dropped", async () => {
      const owner = await pool.connect();
      try {
        await owner.query("begin");
        await owner.query("update profiles set username = 'kelz' where id = $1", [B]);
        const taking = rename(C, "kelechi").then(() => "taken", () => "refused");
        await new Promise((r) => setTimeout(r, 300)); // it is now waiting on the owner's change
        await owner.query("commit");
        assert.equal(await taking, "refused");
      } finally {
        owner.release();
      }
    });
    it("a tip follows the person, not the name", async () => {
      await start();
      await rename(B, "kelz");
      assert.equal((await one("select p.username from tips t join profiles p on p.id = t.to_id"))!.username, "kelz");
      await start();
    });
    it("a generated first name isn't held, and nobody holds more than three", async () => {
      await pool.query("update profiles set username_is_placeholder = true where id = $1", [C]);
      await pool.query("update profiles set username = 'ada_1', username_is_placeholder = false where id = $1", [C]);
      assert.equal((await pool.query("select 1 from held_usernames")).rows.length, 0);
      for (let i = 2; i < 9; i++) await rename(C, `ada_${i}`);
      assert.deepEqual((await pool.query("select username from held_usernames order by username")).rows.map((r) => r.username), ["ada_5", "ada_6", "ada_7"]);
    });
    it("works through a visitor's own login", async () => {
      await asVisitor("update profiles set username = 'kelz' where id = $1", [B]);
    });
  });
});
