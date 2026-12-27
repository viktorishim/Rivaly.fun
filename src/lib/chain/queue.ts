// The transaction queue (chain_txs): the only way Rivaly's server sends on Elysium.
//
//   enqueue()       records a job once (idempotent by key); sends nothing
//   processQueue()  moves every open job forward: send, confirm, or unstick
//   settleJob()     enqueue + process until that job is mined (inline flows)
//
// Rules that keep money safe:
// - Write-ahead: a job's signed hash is saved BEFORE it's broadcast, so a crash
//   mid-send never loses track of a transaction that may be on chain.
// - One nonce per job, handed out under a database lock (chain_tx_assign_nonce).
//   A job that has a nonce always ends mined: confirmed, reverted, or replaced by
//   a no-op at that nonce (cancelled). Never abandoned, or the key would stall.
// - Every status change is a compare-and-set on updated_at, so two servers
//   working the queue at once can't both act on the same row.
// - Stuck jobs are re-sent with the SAME nonce and higher fees; every hash a job
//   ever had is checked for a receipt, so whichever version mined is recorded.
//
// Server-only in practice (it needs signers from server.ts), but it takes its
// store and clients as arguments so it can be tested against a local chain.

import type { StepTimer } from "@/lib/server-timing";
import {
  keccak256,
  type Address,
  type Chain,
  type Hex,
  type HttpTransport,
  type PrivateKeyAccount,
  type PublicClient,
  type WalletClient,
} from "viem";

export type Role = "relayer" | "resolver" | "welcome" | "guardian";
export type TxStatus = "queued" | "sent" | "confirmed" | "reverted" | "cancelled";

export interface TxRow {
  id: string;
  idempotency_key: string;
  chain_id: number;
  role: Role;
  kind: string;
  from_address: string;
  to_address: string;
  data: string;
  value_wei: string;
  nonce: number | null;
  gas_limit: string | null;
  max_fee_per_gas: string | null;
  max_priority_fee_per_gas: string | null;
  tx_hash: string | null;
  replaced_hashes: string[];
  status: TxStatus;
  attempts: number;
  last_error: string | null;
  block_number: number | null;
  room_id: string | null;
  user_id: string | null;
  ref: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
  confirmed_at: string | null;
}

export interface NewJob {
  key: string;
  role: Role;
  kind: string;
  to: Address;
  data: Hex;
  value?: bigint;
  roomId?: string | null;
  userId?: string | null;
  ref?: Record<string, unknown>;
}

export type TxPatch = Partial<Omit<TxRow, "id" | "idempotency_key" | "created_at">>;

/** Where jobs live: chain_txs in production (queue-store.ts), memory in tests. */
export interface QueueStore {
  /** Inserts the job unless its key exists; returns the stored row either way. */
  insertIfAbsent(row: Omit<TxRow, "id" | "created_at" | "updated_at">): Promise<TxRow>;
  byKey(key: string): Promise<TxRow | null>;
  /** Queued and sent jobs for one sender, oldest first. */
  open(chainId: number, from: string): Promise<TxRow[]>;
  /** chain_tx_assign_nonce: the job's nonce (the same one on every retry). */
  assignNonce(id: string, pendingNonce: number): Promise<number>;
  /** Compare-and-set: applies only if the row is still at `expectedUpdatedAt`. */
  update(id: string, expectedUpdatedAt: string, patch: TxPatch): Promise<TxRow | null>;
}

export type Signer = WalletClient<HttpTransport, Chain, PrivateKeyAccount>;

export interface QueueDeps {
  store: QueueStore;
  reader: PublicClient;
  signers: Partial<Record<Role, Signer>>;
  chainId: number;
  /** Re-send a job with higher fees once it's been waiting this long. */
  stuckAfterMs?: number;
  /** Give up on a job that keeps failing its pre-send check, before it has a nonce. */
  maxPreflightAttempts?: number;
  now?: () => number;
  /** Timing only: marks each send step (gas, nonce, fees, sign, save, broadcast, receipt). */
  timer?: StepTimer;
}

const STUCK_AFTER_MS = 45_000;
const MAX_PREFLIGHT_ATTEMPTS = 5;
/** Replacement must beat the old fees; nodes require at least +10%. */
const BUMP_PERCENT = BigInt(125);
const FEE_CEILING_TIMES = BigInt(10);
const HUNDRED = BigInt(100);
/** The most gas a kind of job may need. Far above normal; anything over it isn't the job it says it is. */
const SIGNED_BY_USER = BigInt(1_000_000);
const MAX_GAS: Record<string, bigint> = { tip: SIGNED_BY_USER, withdraw: SIGNED_BY_USER, stake: SIGNED_BY_USER };
const GAS_HEADROOM_PERCENT = BigInt(125);

function nowIso(deps: QueueDeps) {
  return new Date((deps.now ?? Date.now)()).toISOString();
}

function short(error: unknown): string {
  const e = error as { shortMessage?: string; message?: string };
  return (e?.shortMessage ?? e?.message ?? String(error)).slice(0, 500);
}

function signer(deps: QueueDeps, role: Role): Signer {
  const s = deps.signers[role];
  if (!s) throw new Error(`No signer for ${role}.`);
  return s;
}

/** Records a job. Idempotent: the same key always returns the same row. */
export async function enqueue(deps: QueueDeps, job: NewJob): Promise<TxRow> {
  const from = signer(deps, job.role).account.address;
  return deps.store.insertIfAbsent({
    idempotency_key: job.key,
    chain_id: deps.chainId,
    role: job.role,
    kind: job.kind,
    from_address: from,
    to_address: job.to,
    data: job.data,
    value_wei: (job.value ?? BigInt(0)).toString(),
    nonce: null,
    gas_limit: null,
    max_fee_per_gas: null,
    max_priority_fee_per_gas: null,
    tx_hash: null,
    replaced_hashes: [],
    status: "queued",
    attempts: 0,
    last_error: null,
    block_number: null,
    room_id: job.roomId ?? null,
    user_id: job.userId ?? null,
    ref: job.ref ?? {},
    sent_at: null,
    confirmed_at: null,
  });
}

/** Moves every open job of every configured role forward once. */
export async function processQueue(deps: QueueDeps): Promise<void> {
  for (const role of Object.keys(deps.signers) as Role[]) {
    await processSender(deps, role);
  }
}

async function processSender(deps: QueueDeps, role: Role) {
  const from = signer(deps, role).account.address;
  const rows = await deps.store.open(deps.chainId, from);
  deps.timer?.mark("tx.open");
  // Sent jobs first, then queued ones in nonce order (jobs that already hold a
  // nonce before new ones), so a gap is always filled before anything after it.
  const order = (r: TxRow) => (r.status === "sent" ? 0 : r.nonce !== null ? 1 : 2);
  rows.sort((a, b) => order(a) - order(b) || (a.nonce ?? 0) - (b.nonce ?? 0) || a.created_at.localeCompare(b.created_at));
  for (const row of rows) {
    if (row.status === "sent") {
      await checkSent(deps, row);
    } else {
      const ok = await sendQueued(deps, row);
      // A job that holds a nonce but couldn't be broadcast blocks the ones after it.
      if (!ok && row.nonce !== null) return;
    }
  }
}

async function receiptOf(deps: QueueDeps, hash: string) {
  try {
    return await deps.reader.getTransactionReceipt({ hash: hash as Hex });
  } catch {
    return null;
  }
}

/** Whether the node has seen this transaction (pending or mined). */
async function knownToNode(deps: QueueDeps, hash: string): Promise<boolean> {
  try {
    await deps.reader.getTransaction({ hash: hash as Hex });
    return true;
  } catch {
    return false;
  }
}

async function fees(deps: QueueDeps) {
  const f = await deps.reader.estimateFeesPerGas();
  return { maxFeePerGas: f.maxFeePerGas, maxPriorityFeePerGas: f.maxPriorityFeePerGas };
}

// Signers whose RPC has been seen to serve the right chain. viem's
// signTransaction asks the node for its chain id on every call (a round trip
// per send); asking once per signer per server keeps the same protection
// against a misconfigured RPC without paying for it on every stake.
const chainChecked = new WeakSet<Signer>();

async function signAndHash(deps: QueueDeps, row: TxRow, nonce: number, gas: bigint, fee: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }) {
  const s = signer(deps, row.role);
  const tx = {
    to: row.to_address as Address,
    data: row.data as Hex,
    value: BigInt(row.value_wei),
    nonce,
    gas,
    maxFeePerGas: fee.maxFeePerGas,
    maxPriorityFeePerGas: fee.maxPriorityFeePerGas,
    type: "eip1559" as const,
  };
  let serialized: Hex;
  if (chainChecked.has(s)) {
    // Signed locally with the key, exactly as viem does after its check.
    serialized = await s.account.signTransaction(
      { ...tx, chainId: s.chain.id },
      { serializer: s.chain.serializers?.transaction },
    );
  } else {
    // First send: viem confirms the node is on s.chain (throws otherwise).
    serialized = await s.signTransaction({ account: s.account, chain: s.chain, ...tx });
    chainChecked.add(s);
  }
  return { serialized, hash: keccak256(serialized) };
}

async function broadcast(deps: QueueDeps, serialized: Hex): Promise<string | null> {
  try {
    await deps.reader.sendRawTransaction({ serializedTransaction: serialized });
    return null;
  } catch (error) {
    const message = short(error);
    // The node already has it: fine, the write-ahead hash is the one to watch.
    if (/already known|already imported|known transaction/i.test(message)) return null;
    return message;
  }
}

/** Turns a job that can no longer do its work into a no-op at its nonce. */
function asCancel(row: TxRow, reason: string): TxRow {
  return { ...row, to_address: row.from_address, data: "0x", value_wei: "0", ref: { ...row.ref, cancelled: reason } };
}

async function sendQueued(deps: QueueDeps, row: TxRow): Promise<boolean> {
  const from = row.from_address as Address;
  let job = row;

  // Asked at the same time as the gas check below rather than after it (one
  // round trip instead of three). Both are plain reads: nothing is decided
  // with them until the gas check has passed, and the nonce still comes from
  // chain_tx_assign_nonce, which never goes below what the database has handed
  // out. The empty catch only stops an unused failure being "unhandled"; the
  // awaits below still see it.
  const feeAsk = fees(deps);
  feeAsk.catch(() => undefined);
  const pendingAsk = row.nonce === null ? deps.reader.getTransactionCount({ address: from, blockTag: "pending" }) : null;
  pendingAsk?.catch(() => undefined);

  // Pre-send check: would it work right now? A job without a nonce that keeps
  // failing is dropped; a job that already holds a nonce becomes a no-op.
  let gas: bigint;
  try {
    const estimate = await deps.reader.estimateGas({
      account: from,
      to: job.to_address as Address,
      data: job.data as Hex,
      value: BigInt(job.value_wei),
    });
    if (MAX_GAS[job.kind] !== undefined && estimate > MAX_GAS[job.kind]) throw new Error(`needs too much gas: ${estimate}`);
    gas = (estimate * GAS_HEADROOM_PERCENT) / HUNDRED;
    deps.timer?.mark("tx.gas");
  } catch (error) {
    const reason = short(error);
    if (job.nonce === null) {
      const attempts = job.attempts + 1;
      const giveUp = attempts >= (deps.maxPreflightAttempts ?? MAX_PREFLIGHT_ATTEMPTS);
      await deps.store.update(job.id, job.updated_at, {
        attempts,
        last_error: reason,
        status: giveUp ? "cancelled" : "queued",
        updated_at: nowIso(deps),
      });
      return false;
    }
    job = asCancel(job, reason);
    gas = BigInt(21_000);
  }

  let nonce = job.nonce;
  let base = row; // the row version every write below compares against
  if (nonce === null) {
    try {
      const pending = await pendingAsk!;
      nonce = await deps.store.assignNonce(job.id, pending);
      // Assigning touched the row: read it back before writing again.
      const fresh = await deps.store.byKey(job.idempotency_key);
      if (!fresh || fresh.status !== "queued") return true; // another server sent it
      base = fresh;
      deps.timer?.mark("tx.nonce");
    } catch (error) {
      await deps.store.update(job.id, job.updated_at, { last_error: short(error), updated_at: nowIso(deps) });
      return false;
    }
  }

  try {
    const fee = await feeAsk;
    deps.timer?.mark("tx.fees");
    const { serialized, hash } = await signAndHash(deps, job, nonce, gas, fee);
    deps.timer?.mark("tx.sign");
    // Write-ahead: the hash is recorded before the network sees it.
    const saved = await deps.store.update(job.id, base.updated_at, {
      status: "sent",
      nonce,
      to_address: job.to_address,
      data: job.data,
      value_wei: job.value_wei,
      ref: job.ref,
      tx_hash: hash,
      gas_limit: gas.toString(),
      max_fee_per_gas: fee.maxFeePerGas.toString(),
      max_priority_fee_per_gas: fee.maxPriorityFeePerGas.toString(),
      attempts: job.attempts + 1,
      sent_at: nowIso(deps),
      last_error: null,
      updated_at: nowIso(deps),
    });
    if (!saved) return false; // another server got there first; it owns this send
    deps.timer?.mark("tx.save");
    const failed = await broadcast(deps, serialized);
    deps.timer?.mark("tx.broadcast");
    if (failed) {
      // Recorded as sent with a hash the network may not have: checkSent re-sends it.
      await deps.store.update(saved.id, saved.updated_at, { last_error: failed, updated_at: nowIso(deps) });
    }
    return true;
  } catch (error) {
    await deps.store.update(job.id, base.updated_at, { last_error: short(error), updated_at: nowIso(deps) });
    return false;
  }
}

async function checkSent(deps: QueueDeps, row: TxRow) {
  const hashes = [row.tx_hash!, ...row.replaced_hashes];
  for (const hash of hashes) {
    const receipt = await receiptOf(deps, hash);
    deps.timer?.mark("tx.receipt");
    if (!receipt) continue;
    const cancelled = typeof row.ref?.cancelled === "string";
    await deps.store.update(row.id, row.updated_at, {
      status: cancelled ? "cancelled" : receipt.status === "success" ? "confirmed" : "reverted",
      tx_hash: hash,
      replaced_hashes: hashes.filter((h) => h !== hash),
      block_number: Number(receipt.blockNumber),
      confirmed_at: nowIso(deps),
      updated_at: nowIso(deps),
    });
    return;
  }

  const from = row.from_address as Address;
  const mined = await deps.reader.getTransactionCount({ address: from, blockTag: "latest" });
  if (mined > row.nonce!) {
    // The nonce is used but no receipt was found for our hashes yet (the RPC
    // can lag a moment). Look again next round; never re-send a used nonce.
    await deps.store.update(row.id, row.updated_at, {
      last_error: "nonce used on chain; waiting for the receipt",
      updated_at: nowIso(deps),
    });
    return;
  }

  // The network refused it when it was sent (e.g. the sender had no gas) and
  // still doesn't have it: deliver the same transaction again now rather than
  // after the stuck wait. Same nonce, same fees, so the same hash: it can
  // only ever land once. If the fees are stale now, the stuck path below bumps them.
  if (row.last_error && !(await knownToNode(deps, row.tx_hash!))) {
    try {
      const gas = BigInt(row.gas_limit ?? "21000");
      const fee = { maxFeePerGas: BigInt(row.max_fee_per_gas ?? "0"), maxPriorityFeePerGas: BigInt(row.max_priority_fee_per_gas ?? "0") };
      const { serialized, hash } = await signAndHash(deps, row, row.nonce!, gas, fee);
      if (hash === row.tx_hash) {
        const failed = await broadcast(deps, serialized);
        await deps.store.update(row.id, row.updated_at, { last_error: failed, updated_at: nowIso(deps) });
        return;
      }
    } catch {
      // Fall through to the stuck path.
    }
  }

  const waited = (deps.now ?? Date.now)() - Date.parse(row.sent_at ?? row.updated_at);
  if (waited < (deps.stuckAfterMs ?? STUCK_AFTER_MS)) return;

  // Stuck: same nonce, same work, higher fees (at least +25%, or today's if higher).
  try {
    const current = await fees(deps);
    const bump = (old: string | null, now: bigint) => {
      const raised = old ? (BigInt(old) * BUMP_PERCENT) / HUNDRED : now;
      return raised > now ? raised : now;
    };
    const fee = {
      maxFeePerGas: bump(row.max_fee_per_gas, current.maxFeePerGas),
      maxPriorityFeePerGas: bump(row.max_priority_fee_per_gas, current.maxPriorityFeePerGas),
    };
    if (fee.maxPriorityFeePerGas > fee.maxFeePerGas) fee.maxFeePerGas = fee.maxPriorityFeePerGas;
    // A ceiling: ten times today's fee. Past it, something other than the
    // price is holding the transaction, and raising it again only burns gas.
    if (fee.maxFeePerGas > current.maxFeePerGas * FEE_CEILING_TIMES) {
      if (row.last_error !== "fee ceiling reached") await deps.store.update(row.id, row.updated_at, { last_error: "fee ceiling reached", updated_at: nowIso(deps) });
      return;
    }
    const gas = BigInt(row.gas_limit ?? "21000");
    const { serialized, hash } = await signAndHash(deps, row, row.nonce!, gas, fee);
    const saved = await deps.store.update(row.id, row.updated_at, {
      tx_hash: hash,
      replaced_hashes: [row.tx_hash!, ...row.replaced_hashes],
      max_fee_per_gas: fee.maxFeePerGas.toString(),
      max_priority_fee_per_gas: fee.maxPriorityFeePerGas.toString(),
      attempts: row.attempts + 1,
      sent_at: nowIso(deps),
      updated_at: nowIso(deps),
    });
    if (!saved) return;
    const failed = await broadcast(deps, serialized);
    if (failed) await deps.store.update(saved.id, saved.updated_at, { last_error: failed, updated_at: nowIso(deps) });
  } catch (error) {
    await deps.store.update(row.id, row.updated_at, { last_error: short(error), updated_at: nowIso(deps) });
  }
}

/** Enqueues a job and works the queue until it's mined or `timeoutMs` passes. */
export async function settleJob(depsIn: QueueDeps, job: NewJob, timeoutMs = 20_000, pollMs = 500, timer?: StepTimer): Promise<TxRow> {
  const deps = timer ? { ...depsIn, timer } : depsIn;
  await enqueue(deps, job);
  timer?.mark("enqueue");
  const deadline = Date.now() + timeoutMs;
  // Timing only (when a timer is passed): queue passes until the job was
  // broadcast ("send") vs until it was mined ("confirm"), and the waits.
  let passes = 0;
  let sent = false;
  for (;;) {
    passes++;
    await processSender(deps, job.role);
    const row = await deps.store.byKey(job.key);
    timer?.mark(sent ? "confirm" : "send");
    if (row?.tx_hash) sent = true;
    if (!row) throw new Error("job vanished");
    if (row.status === "confirmed" || row.status === "reverted" || row.status === "cancelled") {
      timer?.add("passes", passes);
      return row;
    }
    if (Date.now() >= deadline) {
      timer?.add("passes", passes);
      return row;
    }
    await new Promise((r) => setTimeout(r, pollMs));
    timer?.mark("wait");
  }
}
