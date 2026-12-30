// Server-only. Free stakes (stake_gifts): a gift that can only be staked in a
// founders room, before it ends. The money leaves the gift wallet only once a
// signed stake is ready to go, and the stake follows straight after it.
//
//   activeGift()    the gift this person can use now, or null
//   fundGift()      claims it for one stake and sends it to their wallet
//   settleGift()    the stake's result: used, or left in their wallet
//   recoverGifts()  finishes gifts whose request died (settle cron)

import { encodeFunctionData, stringToHex, type Address } from "viem";
import type { createAdminClient } from "@/lib/supabase/admin";
import { testUsdcAbi } from "../chain/abi.ts";
import { centsToUnits, chainConfig } from "../chain/config.ts";
import { settleJob } from "../chain/queue.ts";
import { chainReader, roleAddress, roleConfigured } from "../chain/server.ts";
import { evmAddress, queueDeps, walletCents, type StakeCall } from "../chain/stake-flow.ts";
import { elysiumWelcomeStatus } from "../grants/signup-elysium.ts";

type Admin = ReturnType<typeof createAdminClient>;

export const GIFTS_FLAG = "stake_gifts";
/** Gas for one transfer is a tiny fraction of this. */
const MIN_HYPE = 0.001;
/** By then a live request is long finished (stake recovery waits 3 minutes). */
const STUCK_MS = 4 * 60_000;

export interface Gift {
  id: string;
  cents: number;
  expiresAt: string;
  opened: boolean;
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
    .select("id, cents, expires_at, opened_at, chain_id")
    .eq("user_id", userId)
    .eq("status", "ready")
    .gt("expires_at", stamp())
    .order("expires_at")
    .limit(1);
  const g = ((data ?? []) as { id: string; cents: number; expires_at: string; opened_at: string | null; chain_id: number }[])[0];
  if (!g || Number(g.chain_id) !== cfg.chain.id) return null;
  return { id: g.id, cents: Number(g.cents), expiresAt: g.expires_at, opened: g.opened_at !== null };
}

export type FundResult = { ok: true } | { ok: false; error: string; pending?: boolean };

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
  g: { giftId: string; userId: string; intentId: string; roomId: string; wallet: string; amountCents: number; stake: StakeCall },
): Promise<FundResult> {
  const cfg = chainConfig();
  const to = evmAddress(g.wallet);
  if (!cfg || !to || !roleConfigured("welcome")) return { ok: false, error: PAUSED };

  const { data: flag } = await admin.from("feature_flags").select("enabled").eq("key", GIFTS_FLAG).maybeSingle();
  if ((flag as { enabled?: boolean } | null)?.enabled !== true) return { ok: false, error: PAUSED };
  const { data: room } = await admin.from("rooms").select("founders").eq("id", g.roomId).maybeSingle();
  if ((room as { founders?: boolean } | null)?.founders !== true) return { ok: false, error: "Your free stake only works in founders rooms." };

  const { data: row } = await admin.from("stake_gifts").select("cents, attempts, chain_id").eq("id", g.giftId).eq("user_id", g.userId).maybeSingle();
  const found = row as { cents: number; attempts: number; chain_id: number } | null;
  if (!found || Number(found.chain_id) !== cfg.chain.id) return { ok: false, error: PAUSED };
  const cents = Number(found.cents);

  // Their own part must still be there and the stake must be able to land, or it would fail after the gift was sent.
  const [own, wallet, lands] = await Promise.all([walletCents(to), elysiumWelcomeStatus(), canLand(g.stake)]);
  if (own + cents < g.amountCents) return { ok: false, error: "Not enough USDC in your wallet for that stake." };
  if (!wallet || wallet.usdcCents < cents || wallet.hype < MIN_HYPE) return { ok: false, error: PAUSED };
  if (!lands) return { ok: false, error: "This room can't take that stake right now. Your free stake is still yours." };

  const attempt = Number(found.attempts) + 1;
  const { data: claimed, error } = await admin
    .from("stake_gifts")
    .update({ status: "using", attempts: attempt, intent_id: g.intentId, room_id: g.roomId, updated_at: stamp() })
    .eq("id", g.giftId)
    .eq("status", "ready")
    .eq("attempts", found.attempts)
    .gt("expires_at", stamp())
    .select("id")
    .maybeSingle();
  if (error || !claimed) return { ok: false, error: "Your free stake has ended or is already in use." };

  const tx = await settleJob(queueDeps(admin), {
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

/** After a funded stake: in the room, or (the stake didn't land) left in their wallet. Only the stake it was sent for decides. */
export async function settleGift(admin: Admin, giftId: string, intentId: string, placed: boolean) {
  await admin
    .from("stake_gifts")
    .update({ status: placed ? "used" : "returned", updated_at: stamp() })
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
        .update({ status: stake === "completed" ? "used" : "returned", tx_hash: tx.tx_hash, updated_at: stamp() })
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
