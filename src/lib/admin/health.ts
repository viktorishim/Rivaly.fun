import { db } from "./data";
import { chainConfig } from "@/lib/chain/config";
import { chainReader, roleAddress, roleConfigured, type Role } from "@/lib/chain/server";
import { contractBooks } from "@/lib/chain/fees";
import { readRoom } from "@/lib/chain/rooms";
import { rivalyRoomsAbi } from "@/lib/chain/abi";
import { moneyPaused, syncNetwork } from "@/lib/chain/network";

/** Below this a key can't keep sending (a stake costs ~0.00003 HYPE at 0.1 gwei). */
const ELYSIUM_MIN_GAS = 0.005;
const ELYSIUM_OFF = "not set up on this deployment yet";

// Live health checks for /admin → System. Each check is timed and never
// throws — a broken dependency shows as a red row, not a broken page.

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
  ms: number | null;
}

async function timed(name: string, run: () => Promise<string>): Promise<Check> {
  const t = Date.now();
  try {
    const detail = await Promise.race([run(), new Promise<string>((_, reject) => setTimeout(() => reject(new Error("timed out after 8s")), 8000))]);
    return { name, ok: true, detail, ms: Date.now() - t };
  } catch (e) {
    return { name, ok: false, detail: e instanceof Error ? e.message : String(e), ms: Date.now() - t };
  }
}

const WORKER_HEALTH_URL = process.env.WORKER_HEALTH_URL ?? "https://rivaly-txline-worker.onrender.com/health";

export interface WorkerHealth {
  healthy: boolean;
  connected: boolean;
  startedAt: string;
  lastEventAt: string | null;
  messages: number;
  applied: number;
  reconnects: number;
  lastError: string | null;
  bigballs?: {
    on: boolean;
    callsToday: number;
    lastPollAt: string | null;
    nextPollInS: number | null;
    lastFixturesAt: string | null;
    lastFixtures: { leagues: number; fetched: number; errors: string[] } | null;
    lastPoll: { polled: number; calls: number; goals: number; confirmedFinals: number; errors: string[] } | null;
    lastError: string | null;
  };
}

export async function workerHealth(): Promise<WorkerHealth | null> {
  try {
    const res = await fetch(WORKER_HEALTH_URL, { cache: "no-store", signal: AbortSignal.timeout(8000) });
    return (await res.json()) as WorkerHealth;
  } catch {
    return null;
  }
}

/** Open Elysium rooms: does the contract hold what the database says was staked? */
export async function elysiumRooms(): Promise<{ rooms: number; mismatched: string[] }> {
  const cfg = chainConfig();
  if (!cfg) return { rooms: 0, mismatched: [] };
  const { data } = await db()
    .from("rooms")
    .select("id, entries(amount_cents, side, stake_tx_signature)")
    .eq("custody", "elysium")
    .in("status", ["open", "live"])
    .limit(50);
  const rows = (data ?? []) as { id: string; entries: { amount_cents: number; side: string; stake_tx_signature: string | null }[] }[];
  const mismatched: string[] = [];
  for (const r of rows) {
    const staked = r.entries.filter((e) => e.stake_tx_signature);
    const yes = staked.filter((e) => e.side === "yes").reduce((s, e) => s + Number(e.amount_cents), 0);
    const no = staked.filter((e) => e.side === "no").reduce((s, e) => s + Number(e.amount_cents), 0);
    const chain = await readRoom(chainReader(), cfg, r.id).catch(() => null);
    // Resolved on chain but not yet settled in the database is fine (settlement is mid-way).
    if (!chain || !chain.exists || (chain.outcome === null && (chain.yesCents !== yes || chain.noCents !== no))) mismatched.push(r.id);
  }
  return { rooms: rows.length, mismatched };
}

export async function runChecks(): Promise<{ checks: Check[]; worker: WorkerHealth | null }> {
  const worker = await workerHealth();
  const checks = await Promise.all([
    timed("Database (Supabase)", async () => {
      const { count, error } = await db().from("profiles").select("id", { count: "exact", head: true });
      if (error) throw new Error(error.message);
      return `${count} profiles readable`;
    }),
    timed("Elysium contract (RivalyRooms)", async () => {
      if (!chainConfig()) return ELYSIUM_OFF;
      const b = await contractBooks();
      const detail = `holds $${(b.heldCents / 100).toFixed(2)}; owes $${(b.owedCents / 100).toFixed(2)} (Rivaly's uncollected fees $${(b.treasuryAccruedCents / 100).toFixed(2)})`;
      if (!b.solvent) throw new Error(`SHORT — ${detail}`);
      return detail;
    }),
    timed("Elysium gas (HYPE)", async () => {
      if (!chainConfig()) return ELYSIUM_OFF;
      const roles = (["relayer", "resolver", "welcome", "guardian"] as Role[]).filter((r) => roleConfigured(r));
      if (!roles.length) return "no Elysium keys on this deployment yet";
      const balances = await Promise.all(
        roles.map(async (r) => ({ r, hype: Number(await chainReader().getBalance({ address: roleAddress(r) })) / 1e18 })),
      );
      const detail = balances.map((b) => `${b.r} ${b.hype.toFixed(4)}`).join(" · ");
      const low = balances.filter((b) => b.hype < ELYSIUM_MIN_GAS).map((b) => b.r);
      if (low.length) throw new Error(`LOW (${low.join(", ")}) — top up with HYPE on Elysium · ${detail}`);
      return detail;
    }),
    timed("Rooms waiting on a result", async () => {
      // Kicked off over 4 hours ago and still not paid: the match data can't
      // settle it (no half-time score, a match that never finished, a feed
      // dispute), so a person has to.
      const before = new Date(Date.now() - 4 * 3_600_000).toISOString();
      const { data: open, error } = await db().from("rooms").select("id, match_id").in("status", ["open", "live"]).is("resolved_outcome", null).limit(1000);
      if (error) throw new Error(error.message);
      const matchIds = [...new Set((open ?? []).map((r) => String(r.match_id)))];
      const late = new Set<string>();
      for (let i = 0; i < matchIds.length; i += 150) {
        const { data: past } = await db().from("matches").select("id").in("id", matchIds.slice(i, i + 150)).lt("kickoff_at", before);
        for (const m of past ?? []) late.add(String(m.id));
      }
      const ids = (open ?? []).filter((r) => late.has(String(r.match_id))).map((r) => r.id as string);
      if (ids.length) throw new Error(`${ids.length} room(s) need a result set in Admin: ${ids.slice(0, 5).join(", ")}`);
      return "none: every room past its match has a result";
    }),
    timed("Elysium transaction queue", async () => {
      const since = new Date(Date.now() - 10 * 60_000).toISOString();
      const day = new Date(Date.now() - 24 * 3_600_000).toISOString();
      const [{ count: open }, { data: stuck }, { count: reverted }, { count: cancelled }] = await Promise.all([
        db().from("chain_txs").select("id", { count: "exact", head: true }).in("status", ["queued", "sent"]),
        db().from("chain_txs").select("idempotency_key, status").in("status", ["queued", "sent"]).lt("created_at", since).limit(5),
        db().from("chain_txs").select("id", { count: "exact", head: true }).eq("status", "reverted").gt("created_at", day),
        db().from("chain_txs").select("id", { count: "exact", head: true }).eq("status", "cancelled").gt("created_at", day),
      ]);
      const detail = `${open ?? 0} in flight · ${reverted ?? 0} reverted · ${cancelled ?? 0} refused before sending, in 24h`;
      if (stuck?.length) throw new Error(`${stuck.length}+ waiting over 10 min (${stuck.map((s) => `${s.idempotency_key} ${s.status}`).join(", ")}) · ${detail}`);
      return detail;
    }),
    timed("Network and money", async () => {
      const [n, pause] = await Promise.all([syncNetwork(), moneyPaused()]);
      if (n === "unknown") throw new Error("the active network can't be read: nothing touches a chain");
      const cfg = chainConfig();
      if (!cfg) return `${n} · not set up on this deployment`;
      const read = <T>(functionName: string, args?: unknown[]) =>
        chainReader().readContract({ address: cfg.rooms, abi: rivalyRoomsAbi, functionName, args } as never) as Promise<T>;
      const [stakesPaused, resultsPaused, caps, owed] = await Promise.all([
        read<boolean>("stakesPaused").catch(() => false),
        read<boolean>("resultsPaused").catch(() => false),
        read<readonly [bigint, bigint, bigint, bigint]>("caps").catch(() => null),
        read<bigint>("liabilitiesCents").catch(() => null),
      ]);
      const { count: mismatches } = await db()
        .from("platform_events")
        .select("id", { count: "exact", head: true })
        .eq("type", "SYSTEM_ERROR")
        .contains("metadata", { kind: "result_mismatch" })
        .gt("at", new Date(Date.now() - 24 * 3_600_000).toISOString());
      const total = caps ? Number(caps[3]) : 0;
      const used = owed !== null && total > 0 ? Number(owed) / total : 0;
      const detail = `${n}${pause.paused ? " · money PAUSED" : ""} · contract holds ${Math.round(used * 100)}% of its total cap`;
      const alarms = [
        mismatches ? `${mismatches} result mismatch alert(s) in 24h: check Settlement` : null,
        stakesPaused ? "stakes paused on the contract" : null,
        resultsPaused ? "results paused on the contract (rooms refund at expiry unless unpaused)" : null,
        used >= 0.8 ? "total cap over 80% full" : null,
      ].filter(Boolean);
      if (alarms.length) throw new Error(`${alarms.join(" · ")} · ${detail}`);
      return detail;
    }),
    timed("Elysium rooms", async () => {
      if (!chainConfig()) return ELYSIUM_OFF;
      const v = await elysiumRooms();
      if (v.mismatched.length) throw new Error(`${v.mismatched.length} of ${v.rooms} open Elysium rooms don't match the contract: ${v.mismatched.slice(0, 3).join(", ")}`);
      return v.rooms ? `${v.rooms} open Elysium room${v.rooms === 1 ? "" : "s"}, all match the contract` : "no open Elysium rooms";
    }),
    timed("Render worker", async () => {
      if (!worker) throw new Error(`no answer from ${WORKER_HEALTH_URL}`);
      return `up since ${new Date(worker.startedAt).toLocaleString("en-GB")}, ${worker.reconnects} reconnects`;
    }),
    timed("TxLINE stream (Premier League, NFL)", async () => {
      if (!worker) throw new Error("worker unreachable");
      if (!worker.connected) throw new Error(`disconnected${worker.lastError ? `: ${worker.lastError}` : ""}`);
      return `connected · last event ${worker.lastEventAt ? new Date(worker.lastEventAt).toLocaleString("en-GB") : "none yet"} · ${worker.applied.toLocaleString("en-US")} applied`;
    }),
    timed("Big Balls (UCL, top 5, MLS)", async () => {
      const bb = worker?.bigballs;
      if (!bb?.on) throw new Error("not running (BIGBALLS_API_KEY missing on the worker?)");
      if (bb.lastError) throw new Error(`${bb.callsToday}/500 calls today · last error: ${bb.lastError}`);
      return `${bb.callsToday}/500 calls today · fixtures ${bb.lastFixturesAt ? new Date(bb.lastFixturesAt).toLocaleString("en-GB") : "not yet"} · next poll in ${bb.nextPollInS ?? "?"}s`;
    }),
    timed("Settlement cron", async () => {
      const { data } = await db().from("job_runs").select("started_at, ok").eq("job", "settle").order("started_at", { ascending: false }).limit(1).maybeSingle();
      if (!data) throw new Error("no runs recorded yet (Render must call /api/cron/settle with CRON_SECRET)");
      const ago = Math.round((Date.now() - +new Date(data.started_at)) / 60000);
      // The worker calls it every minute while there's work and every 15
      // minutes otherwise (worker/src/index.ts, SAFETY_HEARTBEAT_MS).
      if (ago > 16) throw new Error(`last run ${ago} minutes ago`);
      if (!data.ok) throw new Error("last run failed — see Jobs");
      return `last run ${ago} min ago`;
    }),
    timed("Config", async () => {
      // Written out in full, not process.env[k]: NEXT_PUBLIC_ values are
      // inlined at build time only when referenced by name, so a dynamic
      // lookup reported keys the live site was actually using as missing.
      const present: Record<string, boolean> = {
        CRON_SECRET: Boolean(process.env.CRON_SECRET),
        NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME: Boolean(process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME),
        NEXT_PUBLIC_KLIPY_API_KEY: Boolean(process.env.NEXT_PUBLIC_KLIPY_API_KEY),
      };
      const missing = Object.keys(present).filter((k) => !present[k]);
      if (missing.length) throw new Error(`missing: ${missing.join(", ")}`);
      return "all expected keys present";
    }),
  ]);
  return { checks, worker };
}
