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
import { RelayError, type RelayApi } from "./api.ts";
import { ELYSIUM_CHAIN_ID, ELYSIUM_USDC, isSolanaAddress, priceBody, quoteBody, readDeposits, readPrice, readQuote, RelayMismatch } from "./check.ts";
import { isRelayRoute, RELAY_NETWORKS, type RelayDeposit, type RelayPrices, type RelayQuote, type RelayRoute } from "./networks.ts";

type Db = Pick<SupabaseClient, "from" | "rpc">;

export const RELAY_FLAG = "relay_deposits";
export const RELAY_WITHDRAW_FLAG = "relay_withdrawals";
/** Both of the above, for admins only. */
export const RELAY_ADMINS_FLAG = "relay_admins";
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
}
const COLUMNS = "route, deposit_address, arrive_micros, seconds, quoted_at";

async function walletOf(db: Db, userId: string): Promise<{ wallet: string; solana: string | null } | null> {
  const { data, error } = await db.from("profiles").select("evm_wallet_address, dynamic_wallet_address").eq("id", userId).maybeSingle();
  if (error || !data) return null;
  const p = data as { evm_wallet_address: string | null; dynamic_wallet_address: string | null };
  if (!p.evm_wallet_address || !isAddress(p.evm_wallet_address)) return null;
  return { wallet: getAddress(p.evm_wallet_address), solana: isSolanaAddress(p.dynamic_wallet_address) ? p.dynamic_wallet_address : null };
}

const quoteFrom = (route: RelayRoute, r: SavedRow): RelayQuote => ({ route, address: r.deposit_address, arriveMicros: Number(r.arrive_micros), seconds: r.seconds });

function messageFor(e: unknown): string {
  if (e instanceof RelayError) {
    if (e.code === "CHAIN_DISABLED" || e.code === "ROUTE_TEMPORARILY_RESTRICTED" || e.code === "INSUFFICIENT_LIQUIDITY") return "This isn't working right now. Try another network.";
    if (/^(BLOCKED|SANCTIONED)_WALLET/.test(e.code)) return "Relay can't deliver to this wallet. Contact support.";
  }
  if (e instanceof RelayMismatch && e.message === "fee too high") return "The fee is too high right now. Try another network.";
  return TRY_AGAIN;
}

/** This person's address for a kind of network. The caller has checked the switch and the network. */
export async function relayAddress(db: Db, api: RelayApi, userId: string, route: unknown, now = Date.now()): Promise<RelayQuoteResult> {
  if (!isRelayRoute(route)) return { ok: false, error: "Pick a network." };
  const { data: restricted, error: restrictedError } = await db.rpc("is_restricted", { p_user: userId });
  if (restrictedError) return { ok: false, error: TRY_AGAIN };
  if (restricted) return { ok: false, error: "Your account can't add money right now. Contact support." };
  const me = await walletOf(db, userId);
  if (!me) return { ok: false, error: "Your wallet isn't ready yet. Reopen the app and try again." };

  // One address per person and route, for good: it takes any number of
  // deposits, so one that was copied yesterday still works today and every
  // deposit can be followed from the same place.
  const key = { user_id: userId, route, recipient: me.wallet };
  const { data: known, error: readError } = await db.from("relay_addresses").select(COLUMNS).match(key).maybeSingle();
  if (readError) return { ok: false, error: TRY_AGAIN };
  if (known && now - Date.parse((known as SavedRow).quoted_at) < FRESH_MS) return { ok: true, quote: quoteFrom(route, known as SavedRow) };

  let quote: RelayQuote;
  try {
    const q = { route, recipient: me.wallet, recovery: route === "evm" ? me.wallet : me.solana };
    quote = readQuote(await api.quote(quoteBody(q)), q);
  } catch (e) {
    console.error("[relay] quote refused", route, e instanceof Error ? e.message : "unknown error");
    return { ok: false, error: messageFor(e) };
  }

  const price = { arrive_micros: quote.arriveMicros, seconds: quote.seconds, quoted_at: new Date(now).toISOString() };
  const { error: insertError } = await db
    .from("relay_addresses")
    .upsert({ ...key, ...price, deposit_address: quote.address }, { onConflict: "user_id,route,recipient", ignoreDuplicates: true });
  if (insertError) {
    console.error("[relay] address not saved", insertError.message);
    return { ok: false, error: TRY_AGAIN };
  }
  const { data: saved, error: saveError } = await db.from("relay_addresses").update(price).match(key).select(COLUMNS).maybeSingle();
  if (saveError || !saved) return { ok: false, error: TRY_AGAIN };
  return { ok: true, quote: quoteFrom(route, saved as SavedRow) };
}

/** This person's recent deposits, newest first. Works with the switch off too, so money on its way can always be followed. */
export async function relayDepositsOf(db: Db, api: RelayApi, userId: string, now = Date.now()): Promise<RelayDeposit[] | null> {
  const me = await walletOf(db, userId);
  if (!me) return null;
  const { data, error } = await db.from("relay_addresses").select(COLUMNS).match({ user_id: userId, recipient: me.wallet });
  if (error || !data) return null;
  let unread = false;
  const found = await Promise.all(
    (data as SavedRow[]).map(async ({ route, deposit_address: address }) => {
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

let prices: { at: number; value: Promise<RelayPrices> } | null = null;

/** What the example becomes from each network. The same for everyone, so it's asked for at most every ten minutes. */
export function relayPrices(api: Pick<RelayApi, "price">, now = Date.now()): Promise<RelayPrices> {
  if (prices && now - prices.at < FRESH_MS) return prices.value;
  const value = (async () => {
    const read = await Promise.all(
      RELAY_NETWORKS.map(async (n) => {
        try {
          return [[n.id, readPrice(await api.price(priceBody(n)), n)]] as const;
        } catch {
          return [];
        }
      }),
    );
    // Some missing: ask again soon rather than in ten minutes.
    if (read.some((r) => r.length === 0) && prices) prices.at = now - FRESH_MS + 30_000;
    return Object.fromEntries(read.flat()) as RelayPrices;
  })();
  prices = { at: now, value };
  return value;
}
