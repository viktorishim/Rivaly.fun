// Server-only. Deposits from other networks: who may start one, whose wallet it
// goes to, and how it's getting on.
//
// The browser only ever says which kind of network the money is on. The wallet is read from
// the account's own profile here, and Relay's answer has to name that same
// wallet (check.ts) before its address is saved or shown. The money goes from
// the sender to Relay to the person's wallet; it never passes through Rivaly.

import type { SupabaseClient } from "@supabase/supabase-js";
import { getAddress, isAddress } from "viem";
import type { ChainConfig } from "../chain/config.ts";
import { covered, RelayError, type RelayApi } from "./api.ts";
import { ELYSIUM_CHAIN_ID, ELYSIUM_USDC, isSolanaAddress, priceBody, quoteBody, readDeposits, readPrice, readQuote, RelayMismatch } from "./check.ts";
import { EXAMPLE_DOLLARS, isFree, isRelayRoute, RELAY_NETWORKS, type RelayDeposit, type RelayPrices, type RelayQuote, type RelayRoute } from "./networks.ts";

type Db = Pick<SupabaseClient, "from" | "rpc">;

export const RELAY_FLAG = "relay_deposits";
export const RELAY_WITHDRAW_FLAG = "relay_withdrawals";
/** Both of the above, for admins only. */
export const RELAY_ADMINS_FLAG = "relay_admins";
/** Rivaly pays Relay's fee, both ways. */
export const RELAY_FREE_FLAG = "relay_free";
/** The same, for admins only, so it can be tried on the live site first. */
export const RELAY_FREE_ADMINS_FLAG = "relay_free_admins";
/** A price this fresh is shown again without asking Relay. */
const FRESH_MS = 10 * 60_000;
/** Finished deposits stop showing after a day; the wallet history keeps them. */
const SHOW_FINISHED_MS = 24 * 60 * 60_000;

export const RELAY_OFF = "Deposits from other networks are off right now. You can still send USDC on Elysium.";
const TRY_AGAIN = "We couldn't get an address just now. Try again in a moment.";

export interface RelaySwitches {
  deposits: boolean;
  withdrawals: boolean;
}

const ALL_OFF: RelaySwitches = { deposits: false, withdrawals: false };

/** What's on for everyone, and whether admins have the rest. Money paused, or anything unreadable, counts as off. */
export async function relayFlags(db: Pick<Db, "from">): Promise<RelaySwitches & { admins: boolean }> {
  const { data, error } = await db.from("feature_flags").select("key, enabled").in("key", [RELAY_FLAG, RELAY_WITHDRAW_FLAG, RELAY_ADMINS_FLAG, "money_paused"]);
  if (error || !data) return { ...ALL_OFF, admins: false };
  const on = (key: string) => (data as { key: string; enabled: boolean }[]).some((f) => f.key === key && f.enabled === true);
  if (on("money_paused")) return { ...ALL_OFF, admins: false };
  return { deposits: on(RELAY_FLAG), withdrawals: on(RELAY_WITHDRAW_FLAG), admins: on(RELAY_ADMINS_FLAG) };
}

/** What this account may use. `userId` must come from the session, never the browser's word. */
export async function relaySwitches(db: Pick<Db, "from">, userId: string | null): Promise<RelaySwitches> {
  const { admins, ...everyone } = await relayFlags(db);
  if (!admins || !userId || (everyone.deposits && everyone.withdrawals)) return everyone;
  const { data, error } = await db.from("admins").select("user_id").eq("user_id", userId).maybeSingle();
  return !error && data ? { deposits: true, withdrawals: true } : everyone;
}
export const relayFlagOn = async (db: Pick<Db, "from">, userId: string | null): Promise<boolean> => (await relaySwitches(db, userId)).deposits;

/** Whether Rivaly pays Relay's fee for this account. Anything unreadable counts as no. */
export async function relayFree(db: Pick<Db, "from">, userId: string | null): Promise<boolean> {
  if (!userId) return false;
  const { data, error } = await db.from("feature_flags").select("key, enabled").in("key", [RELAY_FREE_FLAG, RELAY_FREE_ADMINS_FLAG]);
  if (error || !data) return false;
  const on = (key: string) => (data as { key: string; enabled: boolean }[]).some((f) => f.key === key && f.enabled === true);
  if (on(RELAY_FREE_FLAG)) return true;
  if (!on(RELAY_FREE_ADMINS_FLAG)) return false;
  const admin = await db.from("admins").select("user_id").eq("user_id", userId).maybeSingle();
  return !admin.error && !!admin.data;
}

/** Admins' wallets, lower case. Only a hint of whose session is worth checking. */
export async function adminWallets(db: Pick<Db, "from">): Promise<string[]> {
  const { data, error } = await db.from("admins").select("profile:profiles!admins_user_id_fkey(evm_wallet_address)");
  if (error || !data) return [];
  return (data as unknown as { profile: { evm_wallet_address: string | null } | null }[]).flatMap((a) => a.profile?.evm_wallet_address?.toLowerCase() ?? []);
}

/** Only mainnet, and only while Rivaly's USDC is the one Relay delivers. */
export const relayFits = (cfg: ChainConfig | null): boolean => cfg !== null && cfg.chain.id === ELYSIUM_CHAIN_ID && getAddress(cfg.usdc) === getAddress(ELYSIUM_USDC);

export type RelayQuoteResult = { ok: true; quote: RelayQuote } | { ok: false; error: string };

interface SavedRow {
  route: string;
  deposit_address: string;
  arrive_micros: number;
  seconds: number;
  quoted_at: string;
  /** Another address for the same person, on which Rivaly pays the fee. Only that one may be shown as free. */
  free_address?: string | null;
  free_arrive_micros?: number | null;
  free_quoted_at?: string | null;
  /** Addresses that must never be shown again. Still followed, in case money was sent to one. */
  retired?: string[] | null;
}

const isRetired = (row: SavedRow | null, address: string): boolean => (row?.retired ?? []).some((a) => a.toLowerCase() === address.toLowerCase());

async function walletOf(db: Db, userId: string): Promise<{ wallet: string; solana: string | null } | null> {
  const { data, error } = await db.from("profiles").select("evm_wallet_address, dynamic_wallet_address").eq("id", userId).maybeSingle();
  if (error || !data) return null;
  const p = data as { evm_wallet_address: string | null; dynamic_wallet_address: string | null };
  if (!p.evm_wallet_address || !isAddress(p.evm_wallet_address)) return null;
  return { wallet: getAddress(p.evm_wallet_address), solana: isSolanaAddress(p.dynamic_wallet_address) ? p.dynamic_wallet_address : null };
}

const quoteFrom = (route: RelayRoute, r: SavedRow): RelayQuote => ({ route, address: r.deposit_address, arriveMicros: Number(r.arrive_micros), seconds: r.seconds });
const freeQuoteFrom = (route: RelayRoute, r: SavedRow): RelayQuote | null =>
  r.free_address ? { route, address: r.free_address, arriveMicros: Number(r.free_arrive_micros), seconds: r.seconds } : null;

function messageFor(e: unknown): string {
  if (e instanceof RelayError) {
    if (e.code === "CHAIN_DISABLED" || e.code === "ROUTE_TEMPORARILY_RESTRICTED" || e.code === "INSUFFICIENT_LIQUIDITY") return "This isn't working right now. Try another network.";
    if (/^(BLOCKED|SANCTIONED)_WALLET/.test(e.code)) return "Relay can't deliver to this wallet. Contact support.";
  }
  if (e instanceof RelayMismatch && e.message === "fee too high") return "The fee is too high right now. Try another network.";
  return TRY_AGAIN;
}

/** This person's address for a kind of network. The caller has checked the switch and the network. */
export async function relayAddress(db: Db, api: RelayApi, userId: string, route: unknown, now = Date.now(), free = false): Promise<RelayQuoteResult> {
  if (!isRelayRoute(route)) return { ok: false, error: "Pick a network." };
  const { data: restricted, error: restrictedError } = await db.rpc("is_restricted", { p_user: userId });
  if (restrictedError) return { ok: false, error: TRY_AGAIN };
  if (restricted) return { ok: false, error: "Your account can't add money right now. Contact support." };
  const me = await walletOf(db, userId);
  if (!me) return { ok: false, error: "Your wallet isn't ready yet. Reopen the app and try again." };

  // One address per person and route, for good: it takes any number of
  // deposits, so one that was copied yesterday still works today and every
  // deposit can be followed from the same place. A retired one is the
  // exception: it's replaced here and never shown.
  const key = { user_id: userId, route, recipient: me.wallet };
  const { data: known, error: readError } = await db.from("relay_addresses").select("*").match(key).maybeSingle();
  if (readError) return { ok: false, error: TRY_AGAIN };
  const row = known as SavedRow | null;
  const fresh = (at?: string | null) => !!at && now - Date.parse(at) < FRESH_MS;
  if (free) {
    const saved = row && fresh(row.free_quoted_at) ? freeQuoteFrom(route, row) : await freeAddress(db, api, key, me, route, now);
    if (saved) return { ok: true, quote: saved };
  }
  const replace = row !== null && isRetired(row, row.deposit_address);
  if (row && !replace && fresh(row.quoted_at)) return { ok: true, quote: quoteFrom(route, row) };

  let quote: RelayQuote;
  try {
    const q = { route, recipient: me.wallet, recovery: route === "evm" ? me.wallet : me.solana };
    quote = readQuote(await api.quote(quoteBody(q)), q);
  } catch (e) {
    console.error("[relay] quote refused", route, e instanceof Error ? e.message : "unknown error");
    return { ok: false, error: messageFor(e) };
  }
  if (isRetired(row, quote.address)) {
    console.error("[relay] retired address offered again", route);
    return { ok: false, error: TRY_AGAIN };
  }

  const price = { arrive_micros: quote.arriveMicros, seconds: quote.seconds, quoted_at: new Date(now).toISOString() };
  const { error: insertError } = await db
    .from("relay_addresses")
    .upsert({ ...key, ...price, deposit_address: quote.address }, { onConflict: "user_id,route,recipient", ignoreDuplicates: true });
  if (insertError) {
    console.error("[relay] address not saved", insertError.message);
    return { ok: false, error: TRY_AGAIN };
  }
  if (replace) {
    // Only over the retired one: if two screens ask at once, the first new address stays.
    const swapped = await db.from("relay_addresses").update({ deposit_address: quote.address }).match({ ...key, deposit_address: row.deposit_address });
    if (swapped.error) return { ok: false, error: TRY_AGAIN };
  }
  const { data: saved, error: saveError } = await db.from("relay_addresses").update(price).match(key).select("*").maybeSingle();
  if (saveError || !saved || isRetired(saved as SavedRow, (saved as SavedRow).deposit_address)) return { ok: false, error: TRY_AGAIN };
  return { ok: true, quote: quoteFrom(route, saved as SavedRow) };
}

/**
 * The address on which Rivaly pays the fee. Saved beside the ordinary one, so
 * money sent to either is followed. Null when Relay won't cover it right now:
 * the ordinary address and its real price are shown instead.
 */
async function freeAddress(db: Db, api: RelayApi, key: { user_id: string; route: RelayRoute; recipient: string }, me: { wallet: string; solana: string | null }, route: RelayRoute, now: number): Promise<RelayQuote | null> {
  let quote: RelayQuote;
  try {
    const q = { route, recipient: me.wallet, recovery: route === "evm" ? me.wallet : me.solana, free: true };
    quote = readQuote(await api.quote(quoteBody(q)), q);
  } catch (e) {
    console.error("[relay] fee not covered", route, e instanceof Error ? e.message : "unknown error");
    return null;
  }
  if (!isFree(EXAMPLE_DOLLARS * 1_000_000, quote.arriveMicros)) return null;
  const price = { free_arrive_micros: quote.arriveMicros, free_quoted_at: new Date(now).toISOString(), seconds: quote.seconds };
  const at = new Date(0).toISOString();
  const first = await db
    .from("relay_addresses")
    .upsert({ ...key, deposit_address: quote.address, arrive_micros: quote.arriveMicros, seconds: quote.seconds, quoted_at: at }, { onConflict: "user_id,route,recipient", ignoreDuplicates: true });
  if (first.error) return null;
  // The first one stays for good, even if two screens ask at once.
  const kept = await db.from("relay_addresses").update({ free_address: quote.address }).match(key).is("free_address", null);
  if (kept.error) return null;
  const { data, error } = await db.from("relay_addresses").update(price).match(key).select("*").maybeSingle();
  return error || !data ? null : freeQuoteFrom(route, data as SavedRow);
}

/** This person's recent deposits, newest first. Works with the switch off too, so money on its way can always be followed. */
export async function relayDepositsOf(db: Db, api: RelayApi, userId: string, now = Date.now()): Promise<RelayDeposit[] | null> {
  const me = await walletOf(db, userId);
  if (!me) return null;
  const { data, error } = await db.from("relay_addresses").select("*").match({ user_id: userId, recipient: me.wallet });
  if (error || !data) return null;
  let unread = false;
  const addresses = (data as SavedRow[]).flatMap((r) => [...new Set([r.deposit_address, r.free_address, ...(r.retired ?? [])])].flatMap((address) => (address ? [{ route: r.route, address }] : [])));
  const found = await Promise.all(
    addresses.map(async ({ route, address }) => {
      if (!isRelayRoute(route)) return [];
      try {
        return readDeposits(await api.requests(address), route, address, me.wallet, now);
      } catch (e) {
        console.error("[relay] status not read", route, e instanceof Error ? e.message : "unknown error");
        unread = true;
        return [];
      }
    }),
  );
  const deposits = found
    .flat()
    .filter((d) => d.state === "moving" || d.state === "late" || d.state === "failed" || now - Date.parse(d.startedAt) < SHOW_FINISHED_MS)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  // Nothing read is not the same as nothing sent.
  return unread && deposits.length === 0 ? null : deposits;
}

const kept: { free?: { at: number; value: Promise<RelayPrices> }; paid?: { at: number; value: Promise<RelayPrices> } } = {};

/** What the example becomes from each network. The same for everyone, so it's asked for at most every ten minutes. */
export function relayPrices(api: Pick<RelayApi, "price">, now = Date.now(), free = false): Promise<RelayPrices> {
  const which = free ? "free" : "paid";
  const prices = kept[which];
  if (prices && now - prices.at < FRESH_MS) return prices.value;
  const value = (async () => {
    const read = await Promise.all(
      RELAY_NETWORKS.map(async (n) => {
        try {
          return [[n.id, await covered(free, async (f) => readPrice(await api.price(priceBody(n, f)), n, f))]] as const;
        } catch {
          return [];
        }
      }),
    );
    // Some missing: ask again soon rather than in ten minutes.
    if (read.some((r) => r.length === 0) && kept[which]) kept[which].at = now - FRESH_MS + 30_000;
    return Object.fromEntries(read.flat()) as RelayPrices;
  })();
  kept[which] = { at: now, value };
  return value;
}
