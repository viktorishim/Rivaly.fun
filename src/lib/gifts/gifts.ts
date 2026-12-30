// Server-only. Free stakes (stake_gifts): a gift that can only be staked in a
// founders room, before it ends. The money leaves the gift wallet only once a
// signed stake is ready to go, and the stake follows straight after it.
//
//   activeGift()    the gift this person can use now, or null
//   fundGift()      claims it for one stake and sends it to their wallet
//   settleGift()    the stake's result: used, or kept as a free stake in their wallet
//   recoverGifts()  finishes gifts whose request died (settle cron)

import { encodeFunctionData, stringToHex, type Address } from "viem";
import type { createAdminClient } from "@/lib/supabase/admin";
import { testUsdcAbi } from "../chain/abi.ts";
import { centsToUnits, chainConfig } from "../chain/config.ts";
import { settleJob } from "../chain/queue.ts";
import { chainReader, roleAddress, roleConfigured } from "../chain/server.ts";
import { evmAddress, queueDeps, walletCents, type StakeCall } from "../chain/stake-flow.ts";
import { GIFTS_FLAG, hasRival } from "./hold.ts";
import { elysiumWelcomeStatus } from "../grants/signup-elysium.ts";

type Admin = ReturnType<typeof createAdminClient>;

/** Gas for one transfer is a tiny fraction of this. */
const MIN_HYPE = 0.001;
/** By then a live request is long finished (stake recovery waits 3 minutes). */
const STUCK_MS = 4 * 60_000;

export interface Gift {
  id: string;
  cents: number;
  expiresAt: string;
  opened: boolean;
  /** Already in their wallet: it was sent for a stake that didn't go through. */
  inWallet: boolean;
}

const giftKey = (id: string, attempt: number) => `stake_gift:${id}:${attempt}`;
const stamp = () => new Date(Date.now()).toISOString();

/** The gift this person can use right now. Null when there is none, it ended, or gifts are off. */
export async function activeGift(admin: Admin, userId: string): Promise<Gift | null> {
  const cfg = chainConfig();
  if (!cfg || !roleConfigured("welcome")) return null;
  const { data: flag } = await admin.from("feature_flags").select("enabled").eq("key", GIFTS_FLAG).maybeSingle();
  if ((flag as { enabled?: boolean } | null)?.enabled !== true) return null;
  const { data } = await admin
    .from("stake_gifts")
    .select("id, cents, expires_at, opened_at, chain_id, status")
    .eq("user_id", userId)
    .in("status", ["ready", "returned"])
    .gt("expires_at", stamp())
    .order("expires_at")
    .limit(1);
  const g = ((data ?? []) as { id: string; cents: number; expires_at: string; opened_at: string | null; chain_id: number; status: string }[])[0];
  if (!g || Number(g.chain_id) !== cfg.chain.id) return null;
  return { id: g.id, cents: Number(g.cents), expiresAt: g.expires_at, opened: g.opened_at !== null, inWallet: g.status === "returned" };
}

export type FundResult = { ok: true } | { ok: false; error: string; pending?: boolean };

export const NO_RIVAL = "Your free stake needs someone on the other side first. Take the other side, or come back once someone has.";
const PAUSED = "Free stakes are paused for a moment. Nothing was taken. Try again soon.";

/** Permit2's refusal when the money isn't in the wallet yet: the last thing a stake checks. */
const NO_MONEY_YET = stringToHex("TRANSFER_FROM_FAILED").slice(2);

/**
 * Test-runs the signed stake on chain. The contract and Permit2 check the room,
 * the limits, the position and the signature before they move any money, so any
 * refusal other than the missing money means the stake can't land. No clear
 * answer (the network didn't say why) counts as fine.
 */
async function canLand(stake: StakeCall): Promise<boolean> {
  try {
    await chainReader().call({ account: roleAddress("relayer"), to: stake.to, data: stake.data });
    return true;
  } catch (error) {
    for (let e = error as { data?: unknown; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
      const raw = typeof e.data === "object" && e.data !== null ? (e.data as { data?: unknown }).data : e.data;
      if (typeof raw === "string" && /^0x[0-9a-fA-F]{8}/.test(raw)) return raw.toLowerCase().includes(NO_MONEY_YET);
    }
    return true;
  }
}

/**
 * Claims the gift for one signed stake and sends it to the person's wallet.
 * Claimed in one step, so two stakes at once can't both have it; the transfer
 * is keyed, so it can't be sent twice.
 */
export async function fundGift(
  admin: Admin,
  g: { giftId: string; userId: string; intentId: string; roomId: string; wallet: string; amountCents: number; side: string; stake: StakeCall },
): Promise<FundResult> {
  const cfg = chainConfig();
  const to = evmAddress(g.wallet);
  if (!cfg || !to || !roleConfigured("welcome")) return { ok: false, error: PAUSED };

  const { data: flag } = await admin.from("feature_flags").select("enabled").eq("key", GIFTS_FLAG).maybeSingle();
  if ((flag as { enabled?: boolean } | null)?.enabled !== true) return { ok: false, error: PAUSED };
  const { data: room } = await admin.from("rooms").select("founders, yes_total_cents, no_total_cents").eq("id", g.roomId).maybeSingle();
  if ((room as { founders?: boolean } | null)?.founders !== true) return { ok: false, error: "Your free stake only works in founders rooms." };
  if (!hasRival(room as Record<string, unknown>, g.side)) return { ok: false, error: NO_RIVAL };

  const { data: row } = await admin.from("stake_gifts").select("cents, attempts, chain_id, status").eq("id", g.giftId).eq("user_id", g.userId).maybeSingle();
  const found = row as { cents: number; attempts: number; chain_id: number; status: string } | null;
  if (!found || Number(found.chain_id) !== cfg.chain.id) return { ok: false, error: PAUSED };
  const cents = Number(found.cents);
  const inWallet = found.status === "returned";

  // Their own part must still be there and the stake must be able to land, or it would fail after the gift was sent.
  const [own, wallet, lands] = await Promise.all([walletCents(to), elysiumWelcomeStatus(), canLand(g.stake)]);
  if (own + (inWallet ? 0 : cents) < g.amountCents) return { ok: false, error: "Not enough USDC in your wallet for that stake." };
  if (!inWallet && (!wallet || wallet.usdcCents < cents || wallet.hype < MIN_HYPE)) return { ok: false, error: PAUSED };
  if (!lands) return { ok: false, error: "This room can't take that stake right now. Your free stake is still yours." };

  // Sent once already: the same dollar goes into this stake, and nothing more is sent.
  const attempt = Number(found.attempts) + (inWallet ? 0 : 1);
  const { data: claimed, error } = await admin
    .from("stake_gifts")
    .update({ status: inWallet ? "funded" : "using", attempts: attempt, intent_id: g.intentId, room_id: g.roomId, updated_at: stamp() })
    .eq("id", g.giftId)
    .eq("status", inWallet ? "returned" : "ready")
    .eq("attempts", found.attempts)
    .gt("expires_at", stamp())
    .select("id")
    .maybeSingle();
  if (error || !claimed) return { ok: false, error: "Your free stake has ended or is already in use." };

  // Checked after the claim, which holds the wallet: anything of theirs already on its way out goes first.
  const deps = queueDeps(admin);
  const leaving = await deps.store.open(cfg.chain.id, roleAddress("relayer")).catch(() => null);
  if (!leaving || leaving.some((t) => t.user_id === g.userId)) {
    if (inWallet) await settleGift(admin, g.giftId, g.intentId, false);
    else await release(admin, g.giftId, attempt);
    return { ok: false, error: "Your wallet is still finishing something else. Your free stake is still yours. Try again in a moment." };
  }

  if (inWallet) return { ok: true };

  const tx = await settleJob(deps, {
    key: giftKey(g.giftId, attempt),
    role: "welcome",
    kind: "stake_gift",
    to: cfg.usdc,
    data: encodeFunctionData({ abi: testUsdcAbi, functionName: "transfer", args: [to as Address, centsToUnits(cents)] }),
    userId: g.userId,
    ref: { gift: g.giftId, intent: g.intentId, room: g.roomId },
  });
  if (tx.status === "confirmed") {
    await admin.from("stake_gifts").update({ status: "funded", tx_hash: tx.tx_hash, updated_at: stamp() }).eq("id", g.giftId).eq("attempts", attempt).eq("status", "using");
    return { ok: true };
  }
  if (tx.status === "reverted" || tx.status === "cancelled") {
    await release(admin, g.giftId, attempt);
    return { ok: false, error: PAUSED };
  }
  return { ok: false, pending: true, error: "Your free stake is still on its way. Check back in a moment." };
}

/** Nothing left the gift wallet: theirs to use again until it ends. Only the try that claimed it can let it go. */
async function release(admin: Admin, giftId: string, attempt: number) {
  await admin.from("stake_gifts").update({ status: "ready", intent_id: null, room_id: null, updated_at: stamp() }).eq("id", giftId).eq("attempts", attempt).eq("status", "using");
}

/** Did this stake end up in the room? One that couldn't be recorded before kick-off still plays. */
async function landed(admin: Admin, intentId: string): Promise<boolean> {
  const { data } = await admin.from("stake_intents").select("status, error").eq("id", intentId).maybeSingle();
  const i = data as { status?: string; error?: string | null } | null;
  return i?.status === "completed" || i?.error === "paid_by_settlement";
}

/**
 * After a funded stake: in the room, or (the stake didn't land) still a free
 * stake, now in their wallet (hold.ts). Only the stake it was sent for decides.
 */
export async function settleGift(admin: Admin, giftId: string, intentId: string, placed: boolean) {
  const used = placed || (await landed(admin, intentId));
  await admin
    .from("stake_gifts")
    .update({ status: used ? "used" : "returned", updated_at: stamp() })
    .eq("id", giftId)
    .eq("intent_id", intentId)
    .eq("status", "funded");
}

/** Gifts left mid-way because a request died or the chain was slow. Runs after stake recovery. */
export async function recoverGifts(admin: Admin): Promise<number> {
  if (!chainConfig() || !roleConfigured("welcome")) return 0;
  const { data } = await admin
    .from("stake_gifts")
    .select("id, status, attempts, intent_id")
    .in("status", ["using", "funded"])
    .lt("updated_at", new Date(Date.now() - STUCK_MS).toISOString())
    .limit(50);
  const deps = queueDeps(admin);
  let done = 0;
  for (const g of (data ?? []) as { id: string; status: string; attempts: number; intent_id: string | null }[]) {
    const { data: intent, error } = await admin.from("stake_intents").select("status").eq("id", g.intent_id ?? "").maybeSingle();
    if (error) continue;
    const stake = (intent as { status?: string } | null)?.status;
    if (stake === "submitted" || stake === "prepared") continue; // stake recovery is still on it
    const tx = await deps.store.byKey(giftKey(g.id, g.attempts));
    if (tx && (tx.status === "queued" || tx.status === "sent")) continue;
    if (tx?.status === "confirmed") {
      await admin
        .from("stake_gifts")
        .update({ status: (await landed(admin, g.intent_id ?? "")) ? "used" : "returned", tx_hash: tx.tx_hash, updated_at: stamp() })
        .eq("id", g.id)
        .eq("attempts", g.attempts)
        .eq("status", g.status);
    } else {
      await release(admin, g.id, g.attempts);
    }
    done++;
  }
  return done;
}
