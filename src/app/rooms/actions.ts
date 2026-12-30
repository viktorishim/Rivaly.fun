"use server";

import { stepTimer, type StepTimer } from "@/lib/server-timing";
import { randomUUID } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getMatchById } from "@/lib/supabase/matches";
import { matchIsScored } from "@/lib/supabase/scored-competitions";
import { composeMarket, invalidMarketReason, marketFitsMatch, MIN_STAKE_FLOOR_CENTS, type CreateRoomMarket } from "@/lib/markets";
import { buildLineups } from "@/lib/match-lineups";
import type { EntrySide } from "@/lib/types";
import {
  createPayload,
  elysiumReady,
  elysiumRoomOf,
  evmAddress,
  joinTerms,
  newRoomTerms,
  prepareElysium,
  submitElysium,
  walletCents,
} from "@/lib/chain/stake-flow";
import { StakeError, type RoomTerms } from "@/lib/chain/stakes";
import type { Hex } from "viem";
import { contractCapCents } from "@/lib/chain/stake-cap";
import { lowestCap } from "@/lib/stake-limits";
import { moneyBlocked, stakeBlocked, syncNetwork } from "@/lib/chain/network";
import { activeGift, fundGift, NO_RIVAL, settleGift, type Gift } from "@/lib/gifts/gifts";
import { giftHold, hasRival } from "@/lib/gifts/hold";

// Every stake is a gasless stake into RivalyRooms on Elysium, signed by the
// user's own embedded wallet, in two steps:
//
//   prepareStake       — validate everything, then build the exact terms to
//                        sign and remember them as a stake intent.
//   submitElysiumStake — check the user's signatures, place the stake through
//                        the relayer; only once the contract holds it, write
//                        the room / entry, with the transaction as its receipt.
//
// Intents and entries are written with the service role: an entry must
// never exist without a verified transfer behind it, so clients can't write
// either (see the escrow_phase2 migration).

export type { CreateRoomMarket };

export interface CreateRoomInput {
  matchId: string;
  market: CreateRoomMarket;
  // The creator's own position. A "No" pick in the UI (e.g. "no red card")
  // is sent as the positive claim ("A red card is shown") with side "no", so
  // every market keeps one canonical Yes definition for settlement.
  side: EntrySide;
  stakeCents: number;
  // Room rules. maxStakeCents null = no upper limit.
  minStakeCents: number;
  maxStakeCents: number | null;
  visibility: "public" | "private";
  allowSpectators: boolean;
}

export type StakeRequest =
  | { kind: "create"; room: CreateRoomInput }
  | { kind: "join"; roomId: string; side: EntrySide; amountCents: number };

// `code` lets the UI fix what it can in place — sign in, add USDC.
export type MoneyErrorCode = "not_signed_in" | "insufficient_balance" | "no_wallet";
// `pending`: sent, but not confirmed either way yet; the app follows it up.
type Fail = { ok: false; error: string; code?: MoneyErrorCode; pending?: true };

// The stake's terms (`draft`, bigints as "123n" strings), which the browser
// turns into the EIP-712 messages to sign with stakeMessages(draftFromJson(draft)).
export type PrepareResult = { ok: true; intentId: string; chain: "elysium"; draft: unknown } | Fail;
export type SubmitResult = { ok: true; roomId: string; inviteCode: string | null; signature: string } | Fail;

// Matches from competitions we don't get live scores for (see
// scored-competitions.ts) can't settle, so no money goes into them.
const NOT_COVERED = "We can't follow this match live, so rooms aren't open for it.";

// Rooms one person can have open at once. Far above normal use; it stops
// one account (or a farm of sign-up-grant accounts) flooding Home.
const MAX_OPEN_ROOMS_PER_HOST = 20;

// Leave time to read the wallet's confirm screen before kickoff locks stakes.
const KICKOFF_BUFFER_MS = 60_000;

// A check that couldn't be made counts as failed: no money moves on a guess.
const UNCHECKED: Fail = { ok: false, error: "Couldn't check your stake. Nothing was sent. Try again." };

const isCents = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n);

const DB_ERRORS: Record<string, string> = {
  stake_out_of_range: "That stake is outside this room's limits.",
  stake_below_minimum: "The smallest stake is $1.",
  bad_limits: "Max stake has to be at least the minimum.",
  room_not_found: "Room not found.",
  room_closed: "This room isn't open for entries anymore.",
  already_joined: "You're already in this room.",
  stakes_closed: "Stakes are closed — this match has kicked off.",
  match_not_found: "That match isn't open for rooms.",
};

/** Chain and wallet errors are unreadable; money is the worst place for a stack trace. */
function readable(e: unknown): string {
  if (e instanceof StakeError) return e.message === "stakes are locked" ? DB_ERRORS.stakes_closed : "That room can't take this stake — try another.";
  const raw = e instanceof Error ? e.message : String(e);
  const lower = raw.toLowerCase();
  if (lower.includes("insufficient") || lower.includes("no record of a prior credit")) {
    return "Not enough USDC in your wallet for that stake.";
  }
  if (lower.includes("expired")) return "That took too long to confirm — try again.";
  return "Couldn't send the stake — try again.";
}

interface Validated {
  userId: string;
  /** The user's Elysium wallet, which signs the stake. */
  wallet: `0x${string}`;
  amountCents: number;
  side: EntrySide;
  roomId: string | null;
  payload: Record<string, unknown>;
  /** The terms RivalyRooms holds the stake on. */
  elysium: RoomTerms;
}

async function validate(req: StakeRequest, timer?: StepTimer): Promise<Validated | Fail> {
  const blocked = await moneyBlocked();
  if (blocked) return { ok: false, error: blocked };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  timer?.mark("auth");
  if (!user) return { ok: false, error: "Sign in to continue.", code: "not_signed_in" };
  const notYet = await stakeBlocked(user.id);
  if (notYet) return { ok: false, error: notYet };

  const admin = createAdminClient();
  const { data: profile, error: profileError } = await admin.from("profiles").select("evm_wallet_address").eq("id", user.id).maybeSingle();
  timer?.mark("profile");
  if (profileError) return UNCHECKED;
  const evmWallet = evmAddress(profile?.evm_wallet_address);
  const NO_WALLET: Fail = { ok: false, error: "Your wallet is still being set up — try again in a moment.", code: "no_wallet" };
  const PAUSED: Fail = { ok: false, error: "Stakes are paused right now — try again soon." };

  // Operations controls (/admin): account restrictions, pause switches, the platform stake cap.
  const [{ data: restricted, error: e1 }, { data: flags, error: e2 }, { data: settings, error: e3 }, contractCap] = await Promise.all([
    admin.rpc("is_restricted", { p_user: user.id }),
    admin
      .from("feature_flags")
      .select("key, enabled")
      .in("key", ["stakes_paused", "room_creation_paused"]),
    admin.from("platform_settings").select("*").eq("id", true).maybeSingle(),
    contractCapCents(),
  ]);
  if (e1 || e2 || e3 || !settings) return UNCHECKED;
  if (restricted) return { ok: false, error: "Your account can't stake right now. Contact support if you think this is a mistake." };
  const flagOn = (k: string) => ((flags ?? []) as { key: string; enabled: boolean }[]).some((f) => f.key === k && f.enabled);
  if (flagOn("stakes_paused")) return { ok: false, error: "Stakes are paused for a moment — try again soon." };
  if (req.kind === "create" && flagOn("room_creation_paused")) return { ok: false, error: "New rooms are paused for a moment — try again soon." };
  const platformMax = lowestCap((settings.max_stake_cents as number | null | undefined) ?? null, contractCap);
  // One person's open stakes across all rooms (platform_settings.max_open_cents_per_user).
  const openLimit = (settings as { max_open_cents_per_user?: number | null } | null)?.max_open_cents_per_user ?? null;
  if (openLimit !== null) {
    const { data: open, error } = await admin.rpc("open_stake_cents", { p_user: user.id });
    if (error) return UNCHECKED;
    const amount = req.kind === "create" ? req.room.stakeCents : req.amountCents;
    if (Number(open ?? 0) + amount > openLimit) {
      return { ok: false, error: `You can have up to $${(openLimit / 100).toFixed(0)} in open rooms at once. This stake would go over it.` };
    }
  }
  if (!elysiumReady()) return PAUSED;
  if (!evmWallet) return NO_WALLET;
  let result: Omit<Validated, "userId" | "wallet">;
  let gift: Gift | null = null;
  let giftNeedsRival = false;
  const feesOn = Boolean(settings?.fees_enabled);
  const feeBps = feesOn ? Number(settings?.rivaly_fee_bps ?? 0) : 0;
  const hostFeeBps = feesOn ? Number(settings?.host_fee_bps ?? 0) : 0;

  if (req.kind === "create") {
    const input = req.room;
    const { minStakeCents, maxStakeCents, stakeCents } = input;
    if (!isCents(minStakeCents) || minStakeCents < MIN_STAKE_FLOOR_CENTS) return { ok: false, error: "Minimum stake is too low." };
    if (maxStakeCents !== null && (!isCents(maxStakeCents) || maxStakeCents < minStakeCents)) {
      return { ok: false, error: "Max stake has to be at least the minimum." };
    }
    if (!isCents(stakeCents) || stakeCents < minStakeCents || (maxStakeCents !== null && stakeCents > maxStakeCents)) {
      return { ok: false, error: "Your stake has to sit inside the room's limits." };
    }
    if (input.side !== "yes" && input.side !== "no") return { ok: false, error: "Pick a side." };
    const { count: openRooms, error: openError } = await admin
      .from("rooms")
      .select("id", { count: "exact", head: true })
      .eq("creator_id", user.id)
      .in("status", ["open", "live"]);
    if (openError || openRooms === null) return UNCHECKED;
    // A room already on its way: opening another now is how one tap too many,
    // on a bad connection, would become two rooms.
    const { data: onItsWay, error: wayError } = await admin
      .from("stake_intents")
      .select("id")
      .eq("user_id", user.id)
      .eq("kind", "create")
      .eq("status", "submitted")
      .gt("created_at", new Date(Date.now() - 10 * 60_000).toISOString())
      .limit(1);
    if (wayError) return UNCHECKED;
    if (onItsWay.length > 0) return { ok: false, error: "Your last room is still being set up. Give it a moment, then check My Rooms." };
    if (openRooms >= MAX_OPEN_ROOMS_PER_HOST) {
      return { ok: false, error: `You have ${MAX_OPEN_ROOMS_PER_HOST} rooms open — let some settle before opening more.` };
    }
    const invalid = invalidMarketReason(input.market);
    if (invalid) return { ok: false, error: invalid };

    const match = await getMatchById(input.matchId).catch(() => null);
    if (match === null) return UNCHECKED; // couldn't be read, which isn't the same as "no such match"
    if (!match) return { ok: false, error: "Couldn't find that match — try again." };
    if (match.status !== "scheduled" || +new Date(match.kickoffAt) - Date.now() < KICKOFF_BUFFER_MS) {
      return { ok: false, error: DB_ERRORS.stakes_closed };
    }
    if (!marketFitsMatch(input.market, match)) return { ok: false, error: "That market doesn't exist for this match." };
    // A room settles from the live score feed; no feed, no room.
    const scored = await matchIsScored(admin, input.matchId).catch(() => null);
    if (scored === null) return UNCHECKED;
    if (!scored) return { ok: false, error: NOT_COVERED };

    // Anytime goalscorer: the player must be in this match's line-up, on the
    // side picked. The name comes from the line-up, never from the client.
    let market = input.market;
    if (market.type === "anytime_scorer") {
      const { data: rows, error: rowsError } = await admin
        .from("match_events")
        .select("action, minute, payload")
        .eq("match_id", input.matchId)
        .eq("action", "lineups")
        .order("occurred_at", { ascending: false })
        .limit(1);
      if (rowsError) return UNCHECKED;
      const lineups = buildLineups((rows ?? []) as { action: string; minute: number | null; payload: Record<string, unknown> | null }[], match.homeTeam, match.awayTeam);
      if (!lineups) return { ok: false, error: "The line-ups aren't out yet — try closer to kick-off." };
      const side = lineups[market.team];
      const player = [...side.lines.flat(), ...side.bench].find((p) => p.id === (market as { playerId: number }).playerId);
      if (!player) return { ok: false, error: "That player isn't in the line-up." };
      market = { ...market, player: player.surname || player.name };
    }

    const composed = composeMarket(market, match);
    // The room's id and fee rates are fixed now: its first stake opens it on
    // chain with exactly these. Host fees go to the creator's own Elysium wallet.
    const elysium = newRoomTerms(evmWallet, match.kickoffAt, feeBps, hostFeeBps, input.side, stakeCents);
    result = {
      amountCents: stakeCents,
      side: input.side,
      roomId: null,
      elysium,
      payload: {
        ...createPayload(elysium),
        p_match_id: input.matchId,
        p_prediction: composed.prediction,
        p_market_type: composed.marketType,
        p_market_line: composed.marketLine,
        p_market_side_definition: composed.marketSideDefinition,
        p_settlement_mode: composed.settlementMode,
        p_resolution_source: composed.settlementMode === "auto" ? "Official match result" : "Official match scoresheet",
        p_visibility: input.visibility,
        p_allow_spectators: input.allowSpectators,
        p_min_stake: minStakeCents,
        p_max_stake: maxStakeCents,
      },
    };
  } else {
    const { roomId, side, amountCents } = req;
    if (side !== "yes" && side !== "no") return { ok: false, error: "Pick a side." };
    if (!isCents(amountCents) || amountCents < 1) return { ok: false, error: "Enter your stake." };
    // The service role sees private rooms too — holding the invite code is
    // what got the user this far (room_by_invite_code).
    const { data: room, error: roomError } = await admin
      .from("rooms")
      .select("id, status, match_id, min_stake_cents, max_stake_cents, custody, fee_bps, host_fee_bps, chain_host, chain_lock_at, chain_expires_at, founders, yes_total_cents, no_total_cents")
      .eq("id", roomId)
      .maybeSingle();
    if (roomError) return UNCHECKED;
    if (!room) return { ok: false, error: DB_ERRORS.room_not_found };
    if (room.status !== "open") return { ok: false, error: DB_ERRORS.room_closed };
    // The $1 floor holds on rooms made before it existed too.
    if (amountCents < Math.max(MIN_STAKE_FLOOR_CENTS, room.min_stake_cents) || (room.max_stake_cents !== null && amountCents > room.max_stake_cents)) {
      return { ok: false, error: DB_ERRORS.stake_out_of_range };
    }
    const { data: m, error: matchError } = await admin.from("matches").select("status, kickoff_at").eq("id", room.match_id).maybeSingle();
    if (matchError) return UNCHECKED;
    if (!m || m.status !== "scheduled" || +new Date(m.kickoff_at) - Date.now() < KICKOFF_BUFFER_MS) {
      return { ok: false, error: DB_ERRORS.stakes_closed };
    }
    const scored = await matchIsScored(admin, room.match_id as string).catch(() => null);
    if (scored === null) return UNCHECKED;
    if (!scored) return { ok: false, error: NOT_COVERED };
    const { data: existing, error: existingError } = await admin.from("entries").select("id").eq("room_id", roomId).eq("user_id", user.id).maybeSingle();
    if (existingError) return UNCHECKED;
    if (existing) return { ok: false, error: DB_ERRORS.already_joined };
    // Only Elysium rooms take stakes; the terms are the ones the room's first
    // stake signed, and the contract refuses any other.
    const elysium = room.custody === "elysium" ? joinTerms(room, side, amountCents) : null;
    if (!elysium) return { ok: false, error: DB_ERRORS.room_closed };
    // A free stake is used first, and only in founders rooms.
    if (room.founders === true) gift = await activeGift(admin, user.id);
    if (gift && gift.cents > amountCents) gift = null;
    if (gift && !hasRival(room, side)) {
      gift = null;
      giftNeedsRival = true;
    }
    result = { amountCents, side, roomId, elysium, payload: { p_room: roomId, custody: room.custody, ...(gift ? { gift_id: gift.id } : {}) } };
  }

  if (platformMax !== null && result.amountCents > platformMax) {
    return { ok: false, error: `Stakes are capped at $${(platformMax / 100).toFixed(2)} right now.` };
  }

  try {
    const cents = await walletCents(evmWallet);
    if (cents + (gift && !gift.inWallet ? gift.cents : 0) < result.amountCents) {
      return {
        ok: false,
        error: giftNeedsRival ? NO_RIVAL : `Your wallet has $${(cents / 100).toFixed(2)} USDC — add USDC or lower the stake.`,
        code: "insufficient_balance",
      };
    }
    const held = gift ? null : await giftHold(admin, user.id, result.amountCents, async () => cents);
    if (held) return { ok: false, error: giftNeedsRival ? NO_RIVAL : held };
  } catch {
    return { ok: false, error: "Couldn't read your wallet balance — try again." };
  }

  return { userId: user.id, wallet: evmWallet, ...result };
}

/**
 * The open-stake limit counted again once this stake's intent is saved, now
 * with every stake the user has prepared or sent but not yet recorded. Several
 * stakes started at once each passed the first check alone; this one sees
 * them all, so together they can't go over. Null when within the limit.
 */
async function overOpenLimit(userId: string): Promise<string | null> {
  const admin = createAdminClient();
  const { data: settings, error } = await admin.from("platform_settings").select("max_open_cents_per_user").eq("id", true).maybeSingle();
  if (error || !settings) return UNCHECKED.error;
  const limit = (settings as { max_open_cents_per_user?: number | null } | null)?.max_open_cents_per_user ?? null;
  if (limit === null) return null;
  const recent = new Date(Date.now() - 15 * 60_000).toISOString();
  const [{ data: open, error: e1 }, { data: pending, error: e2 }] = await Promise.all([
    admin.rpc("open_stake_cents", { p_user: userId }),
    admin.from("stake_intents").select("amount_cents").eq("user_id", userId).gt("created_at", recent).or(`status.eq.submitted,and(status.eq.prepared,expires_at.gt.${new Date().toISOString()})`),
  ]);
  if (e1 || e2) return UNCHECKED.error;
  const inFlight = ((pending ?? []) as { amount_cents: number }[]).reduce((sum, r) => sum + Number(r.amount_cents), 0);
  if (Number(open ?? 0) + inFlight <= limit) return null;
  return `You can have up to $${(limit / 100).toFixed(0)} in open rooms at once. This stake would go over it.`;
}

/** Step 1: validate and build the exact stake terms for the user's wallet to sign. */
export async function prepareStake(req: StakeRequest): Promise<PrepareResult> {
  // Measures each step (server log only); changes nothing about the stake.
  const timer = stepTimer("stake-prepare");
  const v = await validate(req, timer);
  timer.mark("checks");
  if ("ok" in v) {
    timer.done(false, { kind: req.kind });
    return v;
  }

  const intentId = randomUUID();

  let draft;
  try {
    draft = await prepareElysium(v.wallet, v.elysium);
    timer.mark("draft");
  } catch (e) {
    timer.done(false, { kind: req.kind, at: "draft" });
    return { ok: false, error: readable(e) };
  }
  const { error } = await createAdminClient().from("stake_intents").insert({
    id: intentId,
    user_id: v.userId,
    kind: req.kind,
    room_id: v.roomId,
    payload: v.payload,
    side: v.side,
    amount_cents: v.amountCents,
    wallet_address: v.wallet,
    // The exact terms the user signs, read back at submit; the deadline is the signature's.
    message_base64: draft.messageBase64,
    last_valid_block_height: draft.deadline,
  });
  timer.mark("save");
  timer.done(!error, { kind: req.kind });
  if (error) return { ok: false, error: "Couldn't start the stake — try again." };
  const over = await overOpenLimit(v.userId);
  if (over) {
    await createAdminClient().from("stake_intents").update({ status: "failed", error: "open_limit" }).eq("id", intentId);
    return { ok: false, error: over };
  }
  return { ok: true, intentId, chain: "elysium", draft: draft.draftJson };
}

const STILL_CONFIRMING = "Your stake is still confirming — it'll show up in a moment.";

// 65 bytes for a normal wallet; longer for a smart wallet (ERC-1271), which the chain checks.
const HEX_SIG = /^0x(?:[0-9a-fA-F]{2}){65,4096}$/;

/** Whether the intent's match is still before kick-off, by the buffer. Null when it can't be read. */
async function stakesStillOpen(admin: ReturnType<typeof createAdminClient>, payload: { p_match_id?: string; p_room?: string } | null): Promise<boolean | null> {
  let matchId = payload?.p_match_id ?? null;
  if (!matchId && payload?.p_room) {
    const { data: room, error } = await admin.from("rooms").select("match_id, status").eq("id", payload.p_room).maybeSingle();
    if (error) return null;
    if (!room || room.status !== "open") return false;
    matchId = room.match_id as string;
  }
  if (!matchId) return false;
  const { data: m, error } = await admin.from("matches").select("status, kickoff_at").eq("id", matchId).maybeSingle();
  if (error) return null;
  return !!m && m.status === "scheduled" && +new Date(m.kickoff_at) - Date.now() >= KICKOFF_BUFFER_MS;
}

/**
 * Step 2 for Elysium rooms: the user's signatures (the stake, plus the
 * one-time USDC permit on a first stake). The relayer sends them; the room /
 * entry is written only once the contract holds the stake.
 */
export async function submitElysiumStake(
  intentId: string,
  signatures: { stake: string; usdcPermit?: string | null },
): Promise<SubmitResult> {
  // Measures each step (server log only); changes nothing about the stake.
  const timer = stepTimer("stake-submit");
  const blocked = await moneyBlocked();
  if (blocked) return { ok: false, error: blocked };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  timer.mark("auth");
  if (!user) {
    timer.done(false, { at: "auth" });
    return { ok: false, error: "Sign in to continue.", code: "not_signed_in" };
  }
  const notYet = await stakeBlocked(user.id);
  if (notYet) return { ok: false, error: notYet };
  if (!HEX_SIG.test(signatures?.stake ?? "") || (signatures.usdcPermit != null && !HEX_SIG.test(signatures.usdcPermit))) {
    return { ok: false, error: "Your wallet's signature didn't match — try again." };
  }
  if (!elysiumReady()) return { ok: false, error: "Stakes are paused right now — try again soon." };
  const admin = createAdminClient();

  // Claim the intent exactly once — a double tap can't send twice.
  const { data: intent, error: claimError } = await admin
    .from("stake_intents")
    .update({ status: "submitted" })
    .eq("id", intentId)
    .eq("user_id", user.id)
    .eq("status", "prepared")
    .gt("expires_at", new Date().toISOString())
    .select("*")
    .maybeSingle();
  timer.mark("claim");
  // Claimed or not, we can't tell: the app asks again rather than starting over.
  if (claimError) return { ok: false, pending: true, error: STILL_CONFIRMING };
  if (!intent) {
    timer.done(false, { at: "claim" });
    return { ok: false, error: "That stake expired — tap again to retry." };
  }
  if (!elysiumRoomOf(intent)) {
    await admin.from("stake_intents").update({ status: "failed", error: "wrong submit path" }).eq("id", intentId);
    return { ok: false, error: "Couldn't send the stake — try again." };
  }
  // Kick-off checked again now, not only when the stake was prepared: a match
  // can start early, and nothing is sent once it has (or is about to).
  const stillOpen = await stakesStillOpen(admin, intent.payload as { p_match_id?: string; p_room?: string } | null);
  if (stillOpen === null) {
    await admin.from("stake_intents").update({ status: "failed", error: UNCHECKED.error }).eq("id", intentId);
    timer.done(false, { at: "kickoff" });
    return UNCHECKED;
  }
  if (!stillOpen) {
    await admin.from("stake_intents").update({ status: "failed", error: "stakes closed at submit" }).eq("id", intentId);
    timer.done(false, { at: "kickoff" });
    return { ok: false, error: DB_ERRORS.stakes_closed };
  }

  const giftId = (intent.payload as { gift_id?: string } | null)?.gift_id ?? null;
  // Their free stake is only for founders rooms: any other stake leaves it where it is.
  const wallet = evmAddress(intent.wallet_address);
  const held = giftId || !wallet ? null : await giftHold(admin, user.id, Number(intent.amount_cents), () => walletCents(wallet));
  if (held) {
    await admin.from("stake_intents").update({ status: "failed", error: "free stake held" }).eq("id", intentId);
    return { ok: false, error: held };
  }
  try {
    const res = await submitElysium(
      admin,
      user.id,
      intent,
      {
        stake: signatures.stake as Hex,
        usdcPermit: (signatures.usdcPermit ?? null) as Hex | null,
      },
      timer,
      giftId
        ? (stake) =>
            fundGift(admin, {
              giftId,
              userId: user.id,
              intentId,
              roomId: String(intent.room_id),
              wallet: String(intent.wallet_address),
              amountCents: Number(intent.amount_cents),
              side: String(intent.side),
              stake,
            })
        : undefined,
    );
    // Still confirming: recovery finishes the gift with the stake.
    if (giftId && (res.ok || !res.pending)) await settleGift(admin, giftId, intentId, res.ok);
    timer.done(res.ok, { kind: String(intent.kind) });
    if (!res.ok) return res.pending ? { ok: false, error: res.error, pending: true } : { ok: false, error: res.error };
    return { ok: true, roomId: res.roomId, inviteCode: res.inviteCode, signature: res.txHash };
  } catch {
    timer.done(false, { at: "send" });
    // Left 'submitted': the recovery pass finishes it from the queue.
    return { ok: false, pending: true, error: STILL_CONFIRMING };
  }
}
