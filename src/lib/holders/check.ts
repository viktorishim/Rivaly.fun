// Server-only. Whether an account holds $RIVALY: read from the chain each time,
// never taken from the browser. The account's own Rivaly wallet counts, plus one
// outside wallet it has proved is its own by signing a message.
//
// $RIVALY only exists on Elysium mainnet, so that's always where it's read,
// whichever network rooms are running on.

import { randomBytes } from "node:crypto";
import { createPublicClient, getAddress, isAddress, verifyMessage, type Address, type Hex, type PublicClient } from "viem";
import { createSiweMessage } from "viem/siwe";
import type { createAdminClient } from "@/lib/supabase/admin";
import { elysium } from "../chain/config.ts";
import { chainTransport } from "../chain/transport.ts";
import { HOLDER_MIN, TOKEN } from "../token.ts";

type Admin = Pick<ReturnType<typeof createAdminClient>, "from" | "rpc">;
export type Reader = Pick<PublicClient, "readContract" | "verifyMessage">;

const MESSAGE_MS = 10 * 60_000;
const UNIT = BigInt(10) ** BigInt(18);
const balanceOf = [{ type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }] }] as const;

export interface Holding {
  /** Has at least HOLDER_MIN across the wallets below. */
  holder: boolean;
  /** Whole $RIVALY held, rounded down. */
  held: number;
  /** How much of it is in their own Rivaly wallet. */
  inRivaly: number;
  /** The outside wallet this account has shown is its own. */
  outside: string | null;
}
export type Outcome<T> = ({ ok: true } & T) | { ok: false; error: string };

const RETRY = "We couldn’t check just now. Try again in a moment.";
const NOT_SIGNED = "That signature doesn’t match the wallet. Try again.";
const EXPIRED = "That took too long. Start again.";
const NOT_ENOUGH = `You need ${HOLDER_MIN.toLocaleString("en-GB")} ${TOKEN.symbol} to wear the coin. Check your wallet at the top of this page.`;
const TAKEN = "That wallet already belongs to another Rivaly account.";

let shared: PublicClient | null = null;
export function tokenReader(): Reader {
  const own = elysium.rpcUrls.default.http[0];
  const set = process.env.ELYSIUM_MAINNET_RPC_URL?.trim();
  shared ??= createPublicClient({ chain: elysium, transport: chainTransport({ chain: elysium, rpcUrl: set?.startsWith("https://") ? set : own }) });
  return shared;
}

/** Whole $RIVALY in one wallet. Balances are public, so this needs no proof. */
export async function heldBy(reader: Reader, address: string): Promise<number> {
  return Number((await reader.readContract({ address: TOKEN.address as Address, abi: balanceOf, functionName: "balanceOf", args: [getAddress(address)] })) / UNIT);
}

/** Whether this account can use the check yet. Anything unreadable counts as no. */
export async function holderCheckOn(db: Admin, userId: string | null): Promise<boolean> {
  const { data, error } = await db.from("feature_flags").select("key, enabled").in("key", ["holder_check", "holder_check_admins"]);
  if (error || !data) return false;
  const on = (key: string) => (data as { key: string; enabled: boolean }[]).some((f) => f.key === key && f.enabled === true);
  if (on("holder_check")) return true;
  if (!userId || !on("holder_check_admins")) return false;
  const { data: admin, error: adminError } = await db.from("admins").select("user_id").eq("user_id", userId).maybeSingle();
  return !adminError && !!admin;
}

/** What this account holds right now. An unreadable balance is an error, never "you hold nothing". */
export async function readHolding(db: Admin, reader: Reader, userId: string): Promise<Outcome<Holding>> {
  const [mine, linked] = await Promise.all([
    db.from("profiles").select("evm_wallet_address").eq("id", userId).maybeSingle(),
    db.from("holder_wallets").select("address").eq("user_id", userId).maybeSingle(),
  ]);
  if (mine.error || linked.error) return { ok: false, error: RETRY };
  const own = (mine.data as { evm_wallet_address: string | null } | null)?.evm_wallet_address ?? null;
  const outside = (linked.data as { address: string } | null)?.address ?? null;
  // The same wallet twice is still one wallet.
  const wallets = [...new Set([own, outside].flatMap((a) => (a && isAddress(a, { strict: false }) ? [getAddress(a)] : [])))];
  try {
    const amounts = await Promise.all(wallets.map((w) => reader.readContract({ address: TOKEN.address as Address, abi: balanceOf, functionName: "balanceOf", args: [w] })));
    const total = amounts.reduce((sum, a) => sum + a, BigInt(0));
    return { ok: true, holder: total >= BigInt(HOLDER_MIN) * UNIT, held: Number(total / UNIT), inRivaly: own && isAddress(own, { strict: false }) ? Number((amounts[0] ?? BigInt(0)) / UNIT) : 0, outside };
  } catch {
    return { ok: false, error: RETRY };
  }
}

/** The words a wallet is asked to sign. The standard sign-in shape, so a wallet warns if any other site shows it. */
export function holderMessage(p: { address: Address; username: string; origin: string; nonce: string; now: Date }): string {
  return createSiweMessage({
    domain: new URL(p.origin).host,
    address: p.address,
    statement: `Show that this wallet belongs to @${p.username} on Rivaly. It moves no money and gives Rivaly no access to the wallet.`,
    uri: `${p.origin}/holders`,
    version: "1",
    chainId: elysium.id,
    nonce: p.nonce,
    issuedAt: p.now,
    expirationTime: new Date(p.now.getTime() + MESSAGE_MS),
  });
}

/** Writes the message for one wallet and account. A new one replaces the last. */
export async function startCheck(db: Admin, userId: string, address: unknown, origin: string, now = new Date()): Promise<Outcome<{ message: string }>> {
  if (typeof address !== "string" || !isAddress(address, { strict: false })) return { ok: false, error: "That isn’t a wallet we can use." };
  const { data, error } = await db.from("profiles").select("username").eq("id", userId).maybeSingle();
  const username = (data as { username: string } | null)?.username;
  if (error || !username) return { ok: false, error: RETRY };
  const nonce = randomBytes(16).toString("hex");
  const message = holderMessage({ address: getAddress(address), username, origin, nonce, now });
  const saved = await db
    .from("holder_checks")
    .upsert({ user_id: userId, address: address.toLowerCase(), nonce, message, expires_at: new Date(now.getTime() + MESSAGE_MS).toISOString() }, { onConflict: "user_id" });
  return saved.error ? { ok: false, error: RETRY } : { ok: true, message };
}

/** Checks the signature against the message this account was given, then saves the wallet. */
export async function finishCheck(db: Admin, reader: Reader, userId: string, signature: unknown, now = new Date()): Promise<Outcome<object>> {
  if (typeof signature !== "string" || signature.length > 10_000 || !/^0x(?:[0-9a-fA-F]{2})+$/.test(signature)) return { ok: false, error: NOT_SIGNED };
  const { data, error } = await db.from("holder_checks").select("address, nonce, message, expires_at").eq("user_id", userId).maybeSingle();
  if (error) return { ok: false, error: RETRY };
  const asked = data as { address: string; nonce: string; message: string; expires_at: string } | null;
  if (!asked || Date.parse(asked.expires_at) <= now.getTime()) return { ok: false, error: EXPIRED };
  const proof = { address: getAddress(asked.address), message: asked.message, signature: signature as Hex };
  // An ordinary wallet is checked here; a contract wallet has to be asked on the chain.
  let theirs = await verifyMessage(proof).catch(() => false);
  if (!theirs) {
    try {
      theirs = await reader.verifyMessage(proof);
    } catch {
      return { ok: false, error: RETRY };
    }
  }
  if (!theirs) return { ok: false, error: NOT_SIGNED };
  const { data: result, error: linkError } = await db.rpc("link_holder_wallet", { p_user: userId, p_nonce: asked.nonce });
  if (linkError) return { ok: false, error: RETRY };
  return result === "linked" ? { ok: true } : { ok: false, error: result === "taken" ? TAKEN : EXPIRED };
}

export async function forgetWallet(db: Admin, userId: string): Promise<Outcome<object>> {
  const { error } = await db.from("holder_wallets").delete().eq("user_id", userId);
  return error ? { ok: false, error: RETRY } : { ok: true };
}

/** Puts the coin beside this account's name. Only someone who holds enough right now can. */
export async function wearCoin(db: Admin, reader: Reader, userId: string, now = new Date()): Promise<Outcome<object>> {
  const holding = await readHolding(db, reader, userId);
  if (!holding.ok) return holding;
  if (!holding.holder) return { ok: false, error: NOT_ENOUGH };
  const { error } = await db.from("holder_badges").upsert({ user_id: userId, checked_at: now.toISOString() }, { onConflict: "user_id" });
  return error ? { ok: false, error: RETRY } : { ok: true };
}

export async function takeCoinOff(db: Admin, userId: string): Promise<Outcome<object>> {
  const { error } = await db.from("holder_badges").delete().eq("user_id", userId);
  return error ? { ok: false, error: RETRY } : { ok: true };
}

const PASS = 200;
const AT_ONCE = 10;

/**
 * Looks at every wearer again, longest unchecked first, and takes the coin off
 * anyone who no longer holds enough. A balance we can't read changes nothing.
 */
export async function recheckCoins(db: Admin, reader: Reader, now = new Date()): Promise<{ checked: number; removed: number; unread: number }> {
  const { data, error } = await db.from("holder_badges").select("user_id").order("checked_at").limit(PASS);
  if (error) throw new Error(error.message);
  const wearers = (data as { user_id: string }[]).map((b) => b.user_id);
  const result = { checked: 0, removed: 0, unread: 0 };
  for (let i = 0; i < wearers.length; i += AT_ONCE) {
    await Promise.all(
      wearers.slice(i, i + AT_ONCE).map(async (userId) => {
        const holding = await readHolding(db, reader, userId);
        const saved = !holding.ok
          ? holding
          : holding.holder
            ? await db.from("holder_badges").update({ checked_at: now.toISOString() }).eq("user_id", userId).then((r) => ({ ok: !r.error }))
            : await takeCoinOff(db, userId);
        if (!holding.ok || !saved.ok) result.unread++;
        else if (holding.holder) result.checked++;
        else result.removed++;
      }),
    );
  }
  return result;
}
