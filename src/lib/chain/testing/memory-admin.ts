// Tests only. A small in-memory stand-in for the Supabase admin client: just
// the tables, filters and database functions the Elysium code paths use
// (stake-flow.ts, fees.ts, settlement/settle-elysium.ts), with the same rules
// as the SQL they mirror (supabase/migrations/20261208090000_elysium_stakes.sql,
// 20261208120000_elysium_fees.sql). It never talks to a real database.
//
// `failNext(fn, message)` makes the next call of a database function return
// that error, to test what happens when writing to the database fails.

type Row = Record<string, unknown>;
type Filter = (r: Row) => boolean;
type Result = { data: unknown; error: { message: string } | null };

const err = (message: string): Result => ({ data: null, error: { message } });

class Query implements PromiseLike<Result> {
  private filters: Filter[] = [];
  private op: "select" | "update" | "insert" | "upsert" | "delete" = "select";
  private cols = "*";
  private patch: Row | Row[] = {};
  private upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {};
  private orderBy: { col: string; asc: boolean } | null = null;
  private max = Infinity;
  private mode: "many" | "maybe" | "single" = "many";
  private returning = false;

  private readonly db: MemoryAdmin;
  private readonly table: string;

  constructor(db: MemoryAdmin, table: string) {
    this.db = db;
    this.table = table;
  }

  select(cols = "*") {
    if (this.op !== "select") this.returning = true;
    this.cols = cols;
    return this;
  }
  update(patch: Row) {
    this.op = "update";
    this.patch = patch;
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }
  insert(rows: Row | Row[]) {
    this.op = "insert";
    this.patch = rows;
    return this;
  }
  upsert(rows: Row | Row[], opts: { onConflict?: string; ignoreDuplicates?: boolean } = {}) {
    this.op = "upsert";
    this.patch = rows;
    this.upsertOpts = opts;
    return this;
  }
  eq(col: string, v: unknown) {
    this.filters.push((r) => r[col] === v);
    return this;
  }
  in(col: string, vs: unknown[]) {
    this.filters.push((r) => vs.includes(r[col]));
    return this;
  }
  /** SQL LIKE with % wildcards only. */
  like(col: string, pattern: string) {
    const re = new RegExp("^" + pattern.split("%").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
    this.filters.push((r) => typeof r[col] === "string" && re.test(r[col] as string));
    return this;
  }
  gt(col: string, v: string) {
    this.filters.push((r) => String(r[col]) > v);
    return this;
  }
  lt(col: string, v: string) {
    this.filters.push((r) => String(r[col]) < v);
    return this;
  }
  is(col: string, v: null) {
    this.filters.push((r) => (r[col] ?? null) === v);
    return this;
  }
  not(col: string, op: string, v: unknown) {
    if (op !== "is" || v !== null) throw new Error(`memory-admin: not(${op}) unsupported`);
    this.filters.push((r) => (r[col] ?? null) !== null);
    return this;
  }
  order(col: string, o: { ascending?: boolean } = {}) {
    this.orderBy = { col, asc: o.ascending !== false };
    return this;
  }
  limit(n: number) {
    this.max = n;
    return this;
  }
  maybeSingle() {
    this.mode = "maybe";
    return this;
  }
  single() {
    this.mode = "single";
    return this;
  }

  then<A = Result, B = never>(ok?: ((v: Result) => A | PromiseLike<A>) | null, no?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve()
      .then(() => this.run())
      .then(ok, no);
  }

  private run(): Result {
    const rows = this.db.rows(this.table);
    const match = () => rows.filter((r) => this.filters.every((f) => f(r)));
    let out: Row[];
    if (this.op === "delete") {
      const gone = new Set(match());
      const keep = rows.filter((r) => !gone.has(r));
      rows.length = 0;
      rows.push(...keep);
      return { data: null, error: null };
    }
    if (this.op === "update") {
      out = match();
      for (const r of out) Object.assign(r, structuredClone(this.patch as Row));
      if (!this.returning) return { data: null, error: null };
    } else if (this.op === "insert" || this.op === "upsert") {
      const list = (Array.isArray(this.patch) ? this.patch : [this.patch]).map((r) => structuredClone(r));
      const keys = (this.upsertOpts.onConflict ?? "id").split(",").map((k) => k.trim());
      out = [];
      for (const r of list) {
        const clash = rows.find((x) => keys.every((k) => x[k] === r[k]) && keys.every((k) => r[k] !== undefined));
        if (clash) {
          if (this.op === "insert") return err(`duplicate key value violates unique constraint on ${this.table}`);
          if (!this.upsertOpts.ignoreDuplicates) Object.assign(clash, r);
          continue;
        }
        const stored = { id: crypto.randomUUID(), created_at: this.db.now(), ...r };
        rows.push(stored);
        out.push(stored);
      }
      if (!this.returning) return { data: null, error: null };
    } else {
      out = match();
    }
    if (this.orderBy) {
      const { col, asc } = this.orderBy;
      out = [...out].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : String(a[col]) > String(b[col]) ? 1 : 0) * (asc ? 1 : -1));
    }
    out = out.slice(0, this.max).map((r) => this.project(r));
    if (this.mode === "many") return { data: out, error: null };
    if (out.length > 1) return err("multiple rows returned");
    if (this.mode === "single" && out.length === 0) return err("no rows returned");
    return { data: out[0] ?? null, error: null };
  }

  /** Picks the selected columns; `alias:table(cols)` joins the row's user (profiles by user_id). */
  private project(r: Row): Row {
    if (this.cols.trim() === "*") return structuredClone(r);
    const out: Row = {};
    for (const part of this.cols.split(/,(?![^(]*\))/).map((s) => s.trim())) {
      const join = /^(\w+):(\w+)\(([^)]*)\)$/.exec(part);
      if (join) {
        const [, alias, table, inner] = join;
        const target = this.db.rows(table).find((x) => x.id === r.user_id);
        out[alias] = target ? Object.fromEntries(inner.split(",").map((c) => [c.trim(), target[c.trim()] ?? null])) : null;
      } else {
        out[part] = structuredClone(r[part] ?? null);
      }
    }
    return out;
  }
}

class RpcCall implements PromiseLike<Result> {
  private mode: "many" | "single" = "many";
  private readonly run: () => Result;
  constructor(run: () => Result) {
    this.run = run;
  }
  single() {
    this.mode = "single";
    return this;
  }
  then<A = Result, B = never>(ok?: ((v: Result) => A | PromiseLike<A>) | null, no?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve()
      .then(() => {
        const r = this.run();
        if (r.error || this.mode === "many") return r;
        return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: null };
      })
      .then(ok, no);
  }
}

export class MemoryAdmin {
  tables = new Map<string, Row[]>();
  private failures = new Map<string, string[]>();

  rows(table: string): Row[] {
    let t = this.tables.get(table);
    if (!t) this.tables.set(table, (t = []));
    return t;
  }

  now() {
    return new Date(Date.now()).toISOString();
  }

  failNext(fn: string, message: string) {
    const q = this.failures.get(fn) ?? [];
    q.push(message);
    this.failures.set(fn, q);
  }

  from(table: string) {
    return new Query(this, table);
  }

  rpc(fn: string, args: Row) {
    return new RpcCall(() => {
      const injected = this.failures.get(fn)?.shift();
      if (injected) return err(injected);
      try {
        const handler = (this.fns as Record<string, (a: Row) => unknown>)[fn];
        if (!handler) return err(`memory-admin: no function ${fn}`);
        return { data: handler(args), error: null };
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e));
      }
    });
  }

  // ── Database functions (the parts the Elysium paths rely on) ──────────────

  private profile(id: unknown) {
    return this.rows("profiles").find((p) => p.id === id);
  }

  private insertEntry(room: Row, user: unknown, side: unknown, cents: unknown, tx: unknown) {
    const entries = this.rows("entries");
    if (entries.some((e) => e.stake_tx_signature === tx)) throw new Error("duplicate key value violates unique constraint entries_stake_tx");
    if (entries.some((e) => e.room_id === room.id && e.user_id === user)) throw new Error("already_joined");
    entries.push({ id: crypto.randomUUID(), room_id: room.id, user_id: user, side, amount_cents: cents, stake_tx_signature: tx, payout_cents: null, is_winner: null, payout_tx_signature: null, created_at: this.now() });
  }

  private fns = {
    create_room_with_stake: (a: Row) => {
      if (a.p_custody !== "elysium") throw new Error("memory-admin: only elysium rooms");
      if (!/^0x[0-9a-fA-F]{64}$/.test(String(a.p_stake_tx))) throw new Error("bad_request");
      if (+new Date(String(a.p_chain_lock_at)) <= Date.now()) throw new Error("stakes_closed");
      const host = this.profile(a.p_user)?.evm_wallet_address;
      if (typeof host !== "string" || host.toLowerCase() !== String(a.p_chain_host).toLowerCase()) throw new Error("bad_request");
      if (this.rows("rooms").some((r) => r.id === a.p_room_id)) throw new Error("duplicate key value violates unique constraint rooms_pkey");
      const room: Row = {
        id: a.p_room_id,
        creator_id: a.p_user,
        status: "open",
        custody: "elysium",
        invite_code: Math.random().toString(36).slice(2, 8),
        fee_bps: a.p_fee_bps,
        host_fee_bps: a.p_host_fee_bps,
        chain_host: a.p_chain_host,
        chain_lock_at: a.p_chain_lock_at,
        chain_expires_at: a.p_chain_expires_at,
        resolved_outcome: null,
        fee_plan: null,
        settled_at: null,
        created_at: this.now(),
      };
      this.insertEntry(room, a.p_user, a.p_side, a.p_stake, a.p_stake_tx);
      this.rows("rooms").push(room);
      return [{ room_id: room.id, invite_code: room.invite_code }];
    },

    join_room_with_stake: (a: Row) => {
      const room = this.rows("rooms").find((r) => r.id === a.p_room);
      if (!room) throw new Error("room_not_found");
      if (room.status !== "open") throw new Error("room_closed");
      if (+new Date(String(room.chain_lock_at)) <= Date.now()) throw new Error("stakes_closed");
      this.insertEntry(room, a.p_user, a.p_side, a.p_amount, a.p_stake_tx);
      return null;
    },

    start_host_claim: (a: Row) => {
      const chain = a.p_chain ?? "solana";
      if (chain !== "solana" && chain !== "elysium") throw new Error("bad_request");
      const claims = this.rows("fee_claims");
      if (claims.some((c) => c.user_id === a.p_user && c.kind === "host" && c.chain === chain && (c.status === "pending" || c.status === "sent"))) {
        throw new Error("claim_in_progress");
      }
      const open = this.unclaimed((f) => f.recipient_id === a.p_user && f.kind === "host" && f.chain === chain);
      const total = open.reduce((s, f) => s + Number(f.cents), 0);
      if (total < Number(a.p_min_cents ?? 100)) throw new Error("below_minimum");
      const id = crypto.randomUUID();
      claims.push({ id, kind: "host", user_id: a.p_user, wallet: a.p_wallet, cents: total, chain, status: "pending", payout_tx_signature: null, created_at: this.now(), confirmed_at: null });
      for (const f of open) f.claim_id = id;
      return [{ claim_id: id, cents: total }];
    },

    start_rivaly_withdrawal: (a: Row) => {
      const chain = a.p_chain ?? "solana";
      if (chain !== "solana" && chain !== "elysium") throw new Error("bad_request");
      const claims = this.rows("fee_claims");
      if (claims.some((c) => c.kind === "rivaly" && c.chain === chain && (c.status === "pending" || c.status === "sent"))) {
        throw new Error("withdrawal_in_progress");
      }
      const open = this.unclaimed((f) => f.kind === "rivaly" && f.chain === chain);
      const total = open.reduce((s, f) => s + Number(f.cents), 0);
      if (total <= 0) throw new Error("nothing_to_withdraw");
      const id = crypto.randomUUID();
      claims.push({ id, kind: "rivaly", user_id: a.p_admin, wallet: a.p_wallet, cents: total, chain, status: "pending", payout_tx_signature: null, created_at: this.now(), confirmed_at: null });
      for (const f of open) f.claim_id = id;
      return [{ claim_id: id, cents: total }];
    },
  };

  /** room_fees not in a live or paid claim (no claim, or its claim failed). */
  private unclaimed(where: Filter): Row[] {
    const claims = this.rows("fee_claims");
    return this.rows("room_fees").filter(
      (f) => where(f) && (f.claim_id == null || claims.find((c) => c.id === f.claim_id)?.status === "failed"),
    );
  }
}
