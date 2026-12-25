// Server-only. Which network Rivaly runs on (testnet or mainnet), and the
// switch between them (Admin → Settings → Network).
//
// The database holds the answer (platform_settings.network); every server
// instance reads it at most every 30 seconds (syncNetwork) and every money
// entry point calls syncNetwork first. Fails closed: if the database can't be
// read for 5 minutes, the network is "unknown" and nothing touches a chain.
//
// The switch is safe because it's slow on purpose:
//   1. Pause money (feature flag money_paused): no stakes, sends, withdrawals,
//      claims, faucet or grants. Wait at least 2 minutes, so every server has
//      re-read the flag and the network.
//   2. Nothing may be in flight: no open rooms, no unsent or unconfirmed
//      transactions, no unexpired stake drafts, no pending claims or grants.
//   3. The target network passes its checks (networkChecks), read live from
//      the chain: contract owned by a Safe, the server keys are the contract's,
//      the caps are no higher than the opening limits, keys have gas.
//   4. Flip, with a reason, in admin_audit. Money stays paused until the owner
//      turns it back on, after looking at the new network in Admin.

import { createPublicClient, getAddress, http, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createAdminClient } from "@/lib/supabase/admin";
import { rivalyRoomsAbi } from "./abi.ts";
import { readResultsPaused } from "./reads.ts";
import { stakeBlockedFor } from "./team.ts";
import { alertsConfigured } from "../telegram/result-alert.ts";
import { ENV_PREFIX, NETWORK_CHAIN, activeNetwork, networkConfig, historyFromBlock, setActiveNetwork, type Network } from "./config.ts";

const FRESH_MS = 30_000;
const STALE_MS = 5 * 60_000;
/** After a failed read, how long to use the last answer before asking again. */
const RETRY_MS = 3_000;
/** How long money must have been paused before the network can change. */
export const PAUSE_BEFORE_SWITCH_MS = 2 * 60_000;

/** Mainnet opening limits: $100 a stake, $2,000 a room, $20,000 in all. */
export const MAINNET_CAPS = { maxStakeCents: 10_000, maxPoolCents: 200_000, maxTotalHeldCents: 2_000_000 } as const;
const MIN_GAS_HYPE = 0.005;

let syncedAt = 0;
let retryAt = 0;
let inflight: Promise<Network | "unknown"> | null = null;

/** Re-reads the active network if the last answer is over 30 seconds old. */
export async function syncNetwork(force = false): Promise<Network | "unknown"> {
  if (!force && syncedAt > 0 && Date.now() - syncedAt < FRESH_MS) return activeNetwork();
  if (!force && Date.now() < retryAt) {
    if (Date.now() - syncedAt > STALE_MS) setActiveNetwork("unknown");
    return activeNetwork();
  }
  inflight ??= (async () => {
    try {
      const { data, error } = await createAdminClient({ quick: true }).from("platform_settings").select("network").eq("id", true).maybeSingle();
      if (error && error.code === "42703") {
        // The column isn't there yet (migration not applied): this deployment predates mainnet.
        setActiveNetwork("testnet");
        syncedAt = Date.now();
      } else if (error || !data) {
        retryAt = Date.now() + RETRY_MS;
        if (Date.now() - syncedAt > STALE_MS) setActiveNetwork("unknown");
      } else {
        setActiveNetwork((data as { network?: string }).network === "mainnet" ? "mainnet" : "testnet");
        syncedAt = Date.now();
      }
    } catch {
      retryAt = Date.now() + RETRY_MS;
      if (Date.now() - syncedAt > STALE_MS) setActiveNetwork("unknown");
    } finally {
      inflight = null;
    }
    return activeNetwork();
  })();
  return inflight;
}

/** Whether money is paused (feature flag money_paused). Unreadable counts as paused. */
export async function moneyPaused(): Promise<{ paused: boolean; since: string | null }> {
  const { data, error } = await createAdminClient().from("feature_flags").select("enabled, updated_at").eq("key", "money_paused").maybeSingle();
  if (error) return { paused: true, since: null };
  const row = data as { enabled: boolean; updated_at: string } | null;
  return { paused: row?.enabled === true, since: row?.enabled ? row.updated_at : null };
}

/** For money entry points: an error message to show, or null when money can move. */
export async function moneyBlocked(): Promise<string | null> {
  const n = await syncNetwork();
  if (n === "unknown") return "Payments are unavailable for a moment. Try again soon.";
  if ((await moneyPaused()).paused) return "Payments are paused for a moment. Try again soon.";
  return null;
}

/** For new stakes, once we know who's asking: limited to the chosen group while mainnet opens (team.ts). */
export async function stakeBlocked(userId: string): Promise<string | null> {
  return stakeBlockedFor(createAdminClient(), await syncNetwork(), userId);
}

export interface Check {
  label: string;
  ok: boolean;
  detail: string;
}

function keyAddress(network: Network, role: "RELAYER_KEY" | "RESOLVER_KEY" | "GUARDIAN_KEY" | "WELCOME_KEY"): Address | null {
  const raw = process.env[`${ENV_PREFIX[network]}${role}`]?.trim();
  if (!raw) return null;
  const hex = (raw.startsWith("0x") ? raw : `0x${raw}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) return null;
  return privateKeyToAccount(hex).address;
}

/** Everything that must hold before `network` can go live. Read live; changes nothing. */
export async function networkChecks(network: Network): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (label: string, ok: boolean, detail: string) => checks.push({ label, ok, detail });
  const cfg = networkConfig(network);
  add("Settings", cfg !== null, cfg ? `${cfg.chain.name}, contract ${cfg.rooms}` : `${ENV_PREFIX[network]}USDC, ROOMS and TRANSFERS must be set on Vercel`);
  const relayer = keyAddress(network, "RELAYER_KEY");
  const resolver = keyAddress(network, "RESOLVER_KEY");
  add("Server keys", relayer !== null && resolver !== null, relayer && resolver ? "relayer and resolver set" : `${ENV_PREFIX[network]}RELAYER_KEY and RESOLVER_KEY must be set`);
  const guard = keyAddress(network, "GUARDIAN_KEY");
  if (network === "mainnet") {
    add("Result alerts", alertsConfigured() !== null, alertsConfigured() ? "sent to the private Telegram chat" : "TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_USERNAME and TELEGRAM_ADMIN_CHAT_ID must be set");
    const from = historyFromBlock(NETWORK_CHAIN.mainnet.id);
    add("Wallet history", from !== null, from !== null ? `starts at block ${from}` : "ELYSIUM_MAINNET_FROM_BLOCK must be the block the contract was deployed in");
  }
  if (!cfg || !relayer || !resolver) return checks;

  const mainnet = network === "mainnet";
  const reader = createPublicClient({ chain: cfg.chain, transport: http(cfg.rpcUrl, { retryCount: 1, timeout: 10_000 }) });
  try {
    const chainId = await reader.getChainId();
    add("Right chain", chainId === cfg.chain.id, `the RPC serves chain ${chainId}`);
    const read = <T>(functionName: string) =>
      reader.readContract({ address: cfg.rooms, abi: rivalyRoomsAbi, functionName } as never) as Promise<T>;
    const [owner, onRelayer, onResolver, guardian, caps, stakesPaused, resultsPaused] = await Promise.all([
      read<Address>("owner"),
      read<Address>("relayer"),
      read<Address>("resolver"),
      mainnet ? read<Address>("guardian") : null,
      read<readonly [bigint, bigint, bigint, bigint]>("caps"),
      read<boolean>("stakesPaused"),
      readResultsPaused(reader as PublicClient, cfg.rooms),
    ]);
    add("Server keys match the contract", getAddress(onRelayer) === relayer && getAddress(onResolver) === resolver, `contract relayer ${onRelayer}, resolver ${onResolver}`);
    // Real money needs a Safe, a guardian and low limits. Testnet's first
    // contract has none of them, and going back to it must stay possible.
    if (guardian !== null) {
      const ownerCode = await reader.getCode({ address: owner });
      add("Owned by a Safe", Boolean(ownerCode && ownerCode !== "0x"), `owner ${owner}${ownerCode && ownerCode !== "0x" ? "" : " is a plain key, not a Safe"}`);
      add("Guardian set", getAddress(guardian) !== relayer && getAddress(guardian) !== resolver, `guardian ${guardian}`);
      const can = guard !== null && getAddress(guardian) === guard;
      add("Payouts can be held", can, can ? "the server has the contract's guardian key" : `${ENV_PREFIX[network]}GUARDIAN_KEY must be the contract's guardian key`);
      const [, maxStake, maxPool, maxTotal] = caps;
      const capsOk =
        maxStake <= BigInt(MAINNET_CAPS.maxStakeCents) && maxPool <= BigInt(MAINNET_CAPS.maxPoolCents) && maxTotal <= BigInt(MAINNET_CAPS.maxTotalHeldCents);
      add("Limits", capsOk, `$${Number(maxStake) / 100} a stake, $${Number(maxPool) / 100} a room, $${Number(maxTotal) / 100} in all`);
    }
    if (network === "mainnet") {
      const { data: s } = await createAdminClient().from("platform_settings").select("*").eq("id", true).maybeSingle();
      const perPerson = (s as { max_open_cents_per_user?: number | null } | null)?.max_open_cents_per_user ?? null;
      add("Per-person limit", perPerson !== null && perPerson > 0, perPerson ? `$${perPerson / 100} open at once per person` : "set it in Fees & limits, so nobody can fill the total limit alone");
    }
    add("Contract running", !stakesPaused && !resultsPaused, stakesPaused || resultsPaused ? "stakes or results are paused on the contract" : "stakes and results open");
    const gas = await Promise.all([relayer, resolver, ...(network === "mainnet" && guard ? [guard] : [])].map((a) => reader.getBalance({ address: a })));
    const low = gas.map((g) => Number(g) / 1e18).filter((h) => h < MIN_GAS_HYPE).length;
    add("Gas", low === 0, low === 0 ? "every server key has HYPE for gas" : `${low} key(s) below ${MIN_GAS_HYPE} HYPE`);
  } catch (e) {
    add("Chain reachable", false, e instanceof Error ? e.message.slice(0, 160) : String(e));
  }
  return checks;
}

/** What still blocks a switch to `to` on the database side (empty when nothing does). */
export async function switchBlockers(to: Network): Promise<string[]> {
  const db = createAdminClient();
  const out: string[] = [];
  const pause = await moneyPaused();
  if (!pause.paused) out.push("Pause money first.");
  else if (pause.since && Date.now() - Date.parse(pause.since) < PAUSE_BEFORE_SWITCH_MS) out.push("Money has to stay paused for 2 minutes before switching.");
  const now = new Date().toISOString();
  const count = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0;
  const [rooms, txs, intents, unrecorded, claims, grants, faucet] = await Promise.all([
    count(db.from("rooms").select("id", { count: "exact", head: true }).in("status", ["open", "live"])),
    count(db.from("chain_txs").select("id", { count: "exact", head: true }).in("status", ["queued", "sent"])),
    count(db.from("stake_intents").select("id", { count: "exact", head: true }).eq("status", "prepared").gt("expires_at", now)),
    // On chain but not yet in the database: sent and waiting to be recorded,
    // or a new room's stake waiting to be refunded or returned. Recovery reads
    // the active network, so these must finish before it changes.
    count(
      db
        .from("stake_intents")
        .select("id", { count: "exact", head: true })
        .or("status.eq.submitted,and(status.eq.failed,error.like.refund_queued:*),and(status.eq.failed,kind.eq.create,error.eq.paid_by_settlement)"),
    ),
    count(db.from("fee_claims").select("id", { count: "exact", head: true }).not("status", "in", "(confirmed,failed)")),
    count(db.from("signup_grants").select("user_id", { count: "exact", head: true }).not("status", "in", "(confirmed,failed)")),
    count(db.from("faucet_claims").select("id", { count: "exact", head: true }).not("status", "in", "(confirmed,failed)")),
  ]);
  if (rooms) out.push(`${rooms} room(s) still open or live: let them settle, or refund them.`);
  if (txs) out.push(`${txs} transaction(s) still being sent.`);
  if (intents) out.push(`${intents} stake(s) being signed right now.`);
  if (unrecorded) out.push(`${unrecorded} stake(s) on chain still being recorded or returned: wait for settlement to finish them.`);
  if (claims) out.push(`${claims} host or Rivaly claim(s) still being paid.`);
  if (grants) out.push(`${grants} sign-up grant(s) still being sent.`);
  if (faucet) out.push(`${faucet} faucet claim(s) still being sent.`);
  if (to === "mainnet") {
    const { data, error } = await db.from("platform_settings").select("faucet_enabled, signup_grant_enabled").eq("id", true).maybeSingle();
    const s = data as { faucet_enabled?: boolean; signup_grant_enabled?: boolean } | null;
    if (error || !s) out.push("The settings can't be read. Try again.");
    if (s?.faucet_enabled) out.push("Turn the faucet off: it hands out test money.");
    if (s?.signup_grant_enabled) out.push("Turn the sign-up grant off: on mainnet it would give away real money.");
  }
  return out;
}
