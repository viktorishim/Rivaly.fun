"use server";

import { MAX_TOTAL_FEE_BPS } from "@/lib/chain/stakes";
import { revalidatePath } from "next/cache";
import { adminForAction } from "@/lib/admin/guard";
import { recordAdminAction } from "@/lib/admin/audit";
import { db, eventContext, loadEvents } from "@/lib/admin/data";
import { describeEvent, type EventLine } from "@/lib/admin/events";
import { settleRoom } from "@/lib/settlement/settle";
import { roomsWithMatches } from "@/lib/settlement/room-match";
import { collectElysiumTreasury } from "@/lib/chain/fees";
import { isMoneyFlag, teamOnly } from "@/lib/chain/team";
import { moneyPaused, networkChecks, switchBlockers, syncNetwork } from "@/lib/chain/network";
import { holdPayout } from "@/lib/chain/hold-payout";
import { sendTestAlert } from "@/lib/telegram/result-alert";
import { chainConfig, type Network } from "@/lib/chain/config";
import { GIFT_CAMPAIGN, GIFT_CENTS, GIFT_DAYS } from "@/lib/gifts/campaign";

// Every admin action: the role is re-checked here on the server, a reason
// is required for anything that affects a person or money, and each one is
// written to admin_audit + the event stream (recordAdminAction). Anything
// that moves money goes through the same settlement code the app uses.

export type ActionResult = { ok: true; message?: string } | { ok: false; error: string };

const fail = (error: string): ActionResult => ({ ok: false, error });
const needReason = (reason: string | undefined) => !reason || reason.trim().length < 3;

// ── Live stream ──────────────────────────────────────────────────────

export interface LiveItem extends EventLine {
  id: string;
  at: string;
  type: string;
  status: string;
}

export async function liveEvents(opts: { types?: string[] | null; limit?: number } = {}): Promise<LiveItem[]> {
  const me = await adminForAction("moderator");
  if ("error" in me) return [];
  const events = await loadEvents({ types: opts.types ?? undefined, limit: Math.min(opts.limit ?? 60, 200) });
  const ctx = await eventContext(events);
  return events.map((e) => ({ id: e.id, at: e.at, type: e.type, status: e.status, ...describeEvent(e, ctx) }));
}

// ── Users ────────────────────────────────────────────────────────────

export async function suspendUser(userId: string, days: number, reason: string): Promise<ActionResult> {
  const me = await adminForAction("moderator");
  if ("error" in me) return fail(me.error);
  if (needReason(reason)) return fail("Add a reason.");
  if (!Number.isFinite(days) || days < 1 || days > 365) return fail("Pick 1–365 days.");
  if (userId === me.userId) return fail("You can't suspend yourself.");
  const until = new Date(Date.now() + days * 86_400_000).toISOString();
  const { data: before } = await db().from("profiles").select("suspended_until, banned_at").eq("id", userId).maybeSingle();
  const { error } = await db().from("profiles").update({ suspended_until: until, moderation_reason: reason }).eq("id", userId);
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "suspend_user", targetType: "user", targetId: userId, reason, before, after: { suspended_until: until }, userId, moderation: true });
  revalidatePath(`/admin/users/${userId}`);
  return { ok: true, message: `Suspended for ${days} day${days === 1 ? "" : "s"}.` };
}

export async function banUser(userId: string, reason: string): Promise<ActionResult> {
  const me = await adminForAction("admin");
  if ("error" in me) return fail(me.error);
  if (needReason(reason)) return fail("Add a reason.");
  if (userId === me.userId) return fail("You can't ban yourself.");
  const now = new Date().toISOString();
  const { error } = await db().from("profiles").update({ banned_at: now, moderation_reason: reason }).eq("id", userId);
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "ban_user", targetType: "user", targetId: userId, reason, after: { banned_at: now }, userId, moderation: true });
  revalidatePath(`/admin/users/${userId}`);
  return { ok: true, message: "Banned. They can't stake, post or chat." };
}

export async function liftRestriction(userId: string, reason: string): Promise<ActionResult> {
  const { data: p } = await db().from("profiles").select("banned_at, suspended_until").eq("id", userId).maybeSingle();
  const me = await adminForAction(p?.banned_at ? "admin" : "moderator");
  if ("error" in me) return fail(me.error);
  if (needReason(reason)) return fail("Add a reason.");
  const { error } = await db().from("profiles").update({ banned_at: null, suspended_until: null, moderation_reason: null }).eq("id", userId);
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "lift_restriction", targetType: "user", targetId: userId, reason, before: p, userId, moderation: true });
  revalidatePath(`/admin/users/${userId}`);
  return { ok: true, message: "Restriction lifted." };
}

export async function addNote(userId: string, body: string): Promise<ActionResult> {
  const me = await adminForAction("moderator");
  if ("error" in me) return fail(me.error);
  const text = body.trim();
  if (!text) return fail("Write something.");
  const { error } = await db().from("admin_notes").insert({ user_id: userId, admin_id: me.userId, body: text.slice(0, 2000) });
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "add_note", targetType: "user", targetId: userId, userId, moderation: true });
  revalidatePath(`/admin/users/${userId}`);
  return { ok: true };
}

const FLAGS = ["watch", "spam", "abuse", "fraud_risk", "multi_account", "other"];

export async function addFlag(userId: string, flag: string, note: string): Promise<ActionResult> {
  const me = await adminForAction("moderator");
  if ("error" in me) return fail(me.error);
  if (!FLAGS.includes(flag)) return fail("Unknown flag.");
  const { error } = await db().from("user_flags").insert({ user_id: userId, flag, note: note.trim() || null, admin_id: me.userId });
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: `flag_${flag}`, targetType: "user", targetId: userId, reason: note, userId, moderation: true });
  revalidatePath(`/admin/users/${userId}`);
  return { ok: true };
}

export async function clearFlag(flagId: string, userId: string): Promise<ActionResult> {
  const me = await adminForAction("moderator");
  if ("error" in me) return fail(me.error);
  const { error } = await db().from("user_flags").update({ cleared_at: new Date().toISOString(), cleared_by: me.userId }).eq("id", flagId);
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "clear_flag", targetType: "flag", targetId: flagId, userId, moderation: true });
  revalidatePath(`/admin/users/${userId}`);
  return { ok: true };
}

// ── Moderation ───────────────────────────────────────────────────────

export async function resolveReport(kind: "post" | "message", targetId: string, resolution: "removed" | "kept", reason: string): Promise<ActionResult> {
  const me = await adminForAction("moderator");
  if ("error" in me) return fail(me.error);
  if (resolution === "removed" && needReason(reason)) return fail("Add a reason for removing it.");
  const table = kind === "post" ? "posts" : "messages";
  const authorCol = kind === "post" ? "author_id" : "user_id";
  const { data: target } = await db().from(table).select(`id, ${authorCol}, hidden_at`).eq("id", targetId).maybeSingle();
  if (!target) return fail("That content no longer exists.");
  if (resolution === "removed") {
    const { error } = await db().from(table).update({ hidden_at: new Date().toISOString() }).eq("id", targetId);
    if (error) return fail(error.message);
  }
  await db()
    .from("content_reports")
    .update({ resolution, resolved_at: new Date().toISOString(), resolved_by: me.userId })
    .eq("target_kind", kind)
    .eq("target_id", targetId)
    .is("resolution", null);
  const authorId = (target as Record<string, string | null>)[authorCol] ?? null;
  await recordAdminAction({ adminId: me.userId, via: me.via, action: resolution === "removed" ? `remove_${kind}` : `keep_${kind}`, targetType: kind, targetId, reason, userId: authorId, moderation: true });
  revalidatePath("/admin/moderation");
  return { ok: true, message: resolution === "removed" ? "Removed for everyone." : "Kept up. Reports closed." };
}

export async function restoreContent(kind: "post" | "message", targetId: string, reason: string): Promise<ActionResult> {
  const me = await adminForAction("moderator");
  if ("error" in me) return fail(me.error);
  if (needReason(reason)) return fail("Add a reason.");
  const { error } = await db().from(kind === "post" ? "posts" : "messages").update({ hidden_at: null }).eq("id", targetId);
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: `restore_${kind}`, targetType: kind, targetId, reason, moderation: true });
  revalidatePath("/admin/moderation");
  return { ok: true, message: "Restored." };
}

// ── Rooms / settlement ───────────────────────────────────────────────

/** Void a room: no result will be used, every stake is refunded by the normal payout run. */
export async function voidRoom(roomId: string, reason: string): Promise<ActionResult> {
  const me = await adminForAction("admin");
  if ("error" in me) return fail(me.error);
  if (needReason(reason)) return fail("Add a reason — it's shown in the audit log.");
  const { data: room } = await db().from("rooms").select("status, resolved_outcome, pending_outcome").eq("id", roomId).maybeSingle();
  if (!room) return fail("Room not found.");
  if (!["open", "live"].includes(room.status as string)) return fail(`This room is already ${room.status}.`);
  if (room.resolved_outcome) return fail(`This room already has a result (${room.resolved_outcome}) and is paying out.`);
  const { data: claimed } = await db()
    .from("rooms")
    .update({ resolved_outcome: "void", resolved_at: new Date().toISOString(), pending_outcome: null, pending_since: null })
    .eq("id", roomId)
    .is("resolved_outcome", null)
    .select("id")
    .maybeSingle();
  if (!claimed) return fail("Settlement got there first — refresh.");
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "void_room", targetType: "room", targetId: roomId, reason, before: room, after: { resolved_outcome: "void" }, roomId });
  // Start the refunds now rather than waiting for the next minute's run.
  const r = await settleRoom(roomId).catch((e) => ({ state: "skipped", detail: e instanceof Error ? e.message : String(e) }));
  revalidatePath(`/admin/rooms/${roomId}`);
  return { ok: true, message: `Voided. Refunds: ${r.state}${"detail" in r && r.detail ? ` (${r.detail})` : ""}.` };
}

export async function rerunSettlement(roomId: string): Promise<ActionResult> {
  const me = await adminForAction("admin");
  if ("error" in me) return fail(me.error);
  const r = await settleRoom(roomId).catch((e) => ({ roomId, state: "skipped" as const, detail: e instanceof Error ? e.message : String(e) }));
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "rerun_settlement", targetType: "room", targetId: roomId, after: r, roomId });
  revalidatePath(`/admin/rooms/${roomId}`);
  return { ok: true, message: `Settlement ran: ${r.state}${r.detail ? ` — ${r.detail}` : ""}.` };
}

/** Stretches a posted result's wait from 30 minutes to 24 hours. Can't change a result or move money. */
export async function holdRoomPayout(roomId: string, reason: string): Promise<ActionResult> {
  const me = await adminForAction("admin");
  if ("error" in me) return fail(me.error);
  if (needReason(reason)) return fail("Add a reason.");
  const r = await holdPayout(roomId, { adminId: me.userId, via: me.via, reason });
  revalidatePath(`/admin/rooms/${roomId}`);
  return r;
}

export interface RoomFacts {
  prediction: string;
  match: string | null;
  score: string | null;
}

/** What a room is about, shown beside an approval that names it. */
export async function roomFacts(roomId: string): Promise<RoomFacts | null> {
  const me = await adminForAction("moderator");
  if ("error" in me || !/^[0-9a-f-]{36}$/.test(roomId)) return null;
  const [room] = await roomsWithMatches(db(), { id: roomId }).catch(() => []);
  if (!room) return null;
  const m = room.match;
  return {
    prediction: room.prediction,
    match: m ? `${m.home_team} v ${m.away_team}` : null,
    score: m && m.home_score !== null && m.away_score !== null ? `${m.home_score}–${m.away_score} (${m.status.replaceAll("_", " ")})` : null,
  };
}

export async function testResultAlert(): Promise<ActionResult> {
  const me = await adminForAction("admin");
  if ("error" in me) return fail(me.error);
  try {
    await sendTestAlert();
    return { ok: true, message: "Sent to the private Telegram chat. Tap its button too." };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "The alert couldn't be sent.");
  }
}

// ── Settings ─────────────────────────────────────────────────────────

export async function setFeatureFlag(key: string, enabled: boolean, reason: string): Promise<ActionResult> {
  const me = await adminForAction("admin");
  if ("error" in me) return fail(me.error);
  if (needReason(reason)) return fail("Add a reason.");
  if (isMoneyFlag(key)) return fail("Change this in Settings → Network, where its safety checks run.");
  const { data: before } = await db().from("feature_flags").select("enabled").eq("key", key).maybeSingle();
  if (!before) return fail("Unknown flag.");
  const { error } = await db().from("feature_flags").update({ enabled, updated_by: me.userId, updated_at: new Date().toISOString() }).eq("key", key);
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: `flag_${key}_${enabled ? "on" : "off"}`, targetType: "setting", targetId: key, reason, before, after: { enabled } });
  revalidatePath("/admin/settings");
  return { ok: true, message: `${key.replaceAll("_", " ")} is ${enabled ? "ON" : "off"}.` };
}

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export async function updateFees(input: { enabled: boolean; rivalyBps: number; hostBps: number; wallet: string; reason: string }): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  if (needReason(input.reason)) return fail("Add a reason.");
  // RivalyRooms refuses rooms whose fees together pass 6%.
  const ok = (n: number) => Number.isInteger(n) && n >= 0;
  if (!ok(input.rivalyBps) || !ok(input.hostBps) || input.rivalyBps + input.hostBps > MAX_TOTAL_FEE_BPS)
    return fail("Rivaly's and the host's fees together can be at most 6% of the winners' profit.");
  const wallet = input.wallet.trim();
  if (wallet && !EVM_ADDRESS.test(wallet)) return fail("That isn't an Elysium (0x…) address.");
  const { data: before } = await db().from("platform_settings").select("fees_enabled, rivaly_fee_bps, host_fee_bps, fee_wallet").eq("id", true).maybeSingle();
  const after = { fees_enabled: input.enabled, rivaly_fee_bps: input.rivalyBps, host_fee_bps: input.hostBps, fee_wallet: wallet || null };
  const { error } = await db().from("platform_settings").update({ ...after, updated_at: new Date().toISOString() }).eq("id", true);
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "update_fees", targetType: "fees", targetId: "platform", reason: input.reason, before, after });
  revalidatePath("/admin/settings");
  return { ok: true, message: "Saved. Applies to rooms created from now on." };
}

// ── Network (testnet ↔ mainnet) ──────────────────────────────────────
// Owner only. See src/lib/chain/network.ts for why the switch is slow.

export async function setMoneyPaused(input: { paused: boolean; reason: string }): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  if (needReason(input.reason)) return fail("Add a reason.");
  const before = await moneyPaused();
  if (!input.paused) {
    const n = await syncNetwork(true);
    if (n === "unknown") return fail("The network can't be read right now, so money stays paused.");
    // Every server re-reads the network within a few minutes of a switch; money
    // waits until they all have, so no stake lands on the old network's books.
    const { data: lastSwitch } = await db().from("admin_audit").select("at").eq("action", "switch_network").order("at", { ascending: false }).limit(1).maybeSingle();
    const since = lastSwitch ? Date.now() - Date.parse((lastSwitch as { at: string }).at) : Infinity;
    if (since < RESUME_AFTER_SWITCH_MS) return fail(`Wait ${Math.ceil((RESUME_AFTER_SWITCH_MS - since) / 60_000)} more minute(s) after the switch, so every server has moved over.`);
    const failing = (await networkChecks(n)).filter((c) => !c.ok);
    if (failing.length) return fail(`Money stays paused: ${failing.map((c) => c.label).join(", ")} failing on ${n}.`);
  }
  const { error } = await db()
    .from("feature_flags")
    .upsert({ key: "money_paused", enabled: input.paused, description: "Stops stakes, sends, withdrawals, claims, faucet and grants", updated_by: me.userId, updated_at: new Date().toISOString() });
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: input.paused ? "pause_money" : "resume_money", targetType: "setting", targetId: "money_paused", reason: input.reason, before, after: { paused: input.paused } });
  revalidatePath("/admin/settings");
  return { ok: true, message: input.paused ? "Money is paused." : "Money is moving again." };
}

const RESUME_AFTER_SWITCH_MS = 6 * 60_000;

export async function switchNetwork(input: { to: Network; confirm: string; reason: string }): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  if (needReason(input.reason)) return fail("Add a reason.");
  if (input.to !== "testnet" && input.to !== "mainnet") return fail("Pick a network.");
  if (input.confirm.trim().toUpperCase() !== input.to.toUpperCase()) return fail(`Type ${input.to.toUpperCase()} to confirm.`);
  const from = await syncNetwork(true);
  if (from === input.to) return fail(`Already on ${input.to}.`);
  const blockers = await switchBlockers(input.to);
  const failing = (await networkChecks(input.to)).filter((c) => !c.ok);
  for (const c of failing) blockers.push(`${c.label}: ${c.detail}`);
  if (blockers.length) return fail(blockers.join(" "));
  if (input.to === "mainnet") {
    // Mainnet always opens to the chosen group first, whatever the setting was.
    const { error: teamError } = await db().from("feature_flags").upsert({ key: "money_team_only", enabled: true, description: TEAM_ONLY, updated_by: me.userId, updated_at: new Date().toISOString() });
    if (teamError) return fail(teamError.message);
  }
  const { error } = await db().from("platform_settings").update({ network: input.to, updated_at: new Date().toISOString() }).eq("id", true);
  if (error) return fail(error.message);
  await syncNetwork(true);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "switch_network", targetType: "setting", targetId: "network", reason: input.reason, before: { network: from }, after: { network: input.to } });
  revalidatePath("/admin/settings");
  return { ok: true, message: `Rivaly is on ${input.to}. Money stays paused: check Admin, then resume it.` };
}

const TEAM_ONLY = "On mainnet, only the chosen group can stake";

/** Opens mainnet staking to everyone, or closes it back to the chosen group. */
export async function setTeamOnly(input: { on: boolean; confirm: string; reason: string }): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  if (needReason(input.reason)) return fail("Add a reason.");
  if (input.on !== true && input.on !== false) return fail("Pick who can stake.");
  if (!input.on && input.confirm.trim().toUpperCase() !== "EVERYONE") return fail("Type EVERYONE to confirm.");
  const before = { team_only: await teamOnly(db()) };
  const { error } = await db().from("feature_flags").upsert({ key: "money_team_only", enabled: input.on, description: TEAM_ONLY, updated_by: me.userId, updated_at: new Date().toISOString() });
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: input.on ? "limit_money_to_team" : "open_money_to_everyone", targetType: "setting", targetId: "money_team_only", reason: input.reason, before, after: { team_only: input.on } });
  revalidatePath("/admin/settings");
  return { ok: true, message: input.on ? "Only the group can stake on mainnet." : "Everyone can stake on mainnet." };
}

export async function addMoneyTeam(username: string): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  const name = username.trim().replace(/^@/, "");
  const { data: p } = await db().from("profiles").select("id").eq("username", name).maybeSingle();
  if (!p) return fail("No user with that username.");
  const { error } = await db().from("money_team").upsert({ user_id: p.id, added_by: me.userId });
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "add_money_team", targetType: "user", targetId: p.id as string, userId: p.id as string });
  revalidatePath("/admin/settings");
  return { ok: true, message: `@${name} can stake on mainnet.` };
}

export async function removeMoneyTeam(userId: string): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  const { error } = await db().from("money_team").delete().eq("user_id", userId);
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "remove_money_team", targetType: "user", targetId: userId, userId });
  revalidatePath("/admin/settings");
  return { ok: true };
}

const limitCents = (dollars: string): number | null => (dollars.trim() === "" ? null : Math.round(Number(dollars) * 100));

export async function updateLimits(input: { maxStakeDollars: string; maxOpenDollars: string; reason: string }): Promise<ActionResult> {
  const me = await adminForAction("admin");
  if ("error" in me) return fail(me.error);
  if (needReason(input.reason)) return fail("Add a reason.");
  const after = { max_stake_cents: limitCents(input.maxStakeDollars), max_open_cents_per_user: limitCents(input.maxOpenDollars) };
  if (Object.values(after).some((c) => c !== null && (!Number.isSafeInteger(c) || c <= 0))) return fail("Enter an amount, or leave it empty for no limit.");
  if (after.max_open_cents_per_user === null && (await syncNetwork(true)) !== "testnet") return fail("On mainnet, each person needs a limit.");
  const { data: before } = await db().from("platform_settings").select("max_stake_cents, max_open_cents_per_user").eq("id", true).maybeSingle();
  const { error } = await db().from("platform_settings").update({ ...after, updated_at: new Date().toISOString() }).eq("id", true);
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "update_limits", targetType: "setting", targetId: "limits", reason: input.reason, before, after });
  revalidatePath("/admin/settings");
  return { ok: true, message: "Limits saved." };
}

export async function updateSignupGrant(input: { enabled: boolean; dollars: string; dailyCapDollars: string; reason: string }): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  if (needReason(input.reason)) return fail("Add a reason.");
  const cents = Math.round(Number(input.dollars) * 100);
  const cap = Math.round(Number(input.dailyCapDollars) * 100);
  if (!Number.isInteger(cents) || cents < 0 || cents > 10000) return fail("The grant must be $0–$100.");
  if (!Number.isInteger(cap) || cap < 0) return fail("Enter a daily cap in dollars.");
  if (input.enabled && (await syncNetwork(true)) !== "testnet") return fail("The sign-up grant gives money away: it stays off on mainnet.");
  const { data: before } = await db().from("platform_settings").select("signup_grant_enabled, signup_grant_cents, signup_grant_daily_cap_cents").eq("id", true).maybeSingle();
  const after = { signup_grant_enabled: input.enabled, signup_grant_cents: cents, signup_grant_daily_cap_cents: cap };
  const { error } = await db().from("platform_settings").update({ ...after, updated_at: new Date().toISOString() }).eq("id", true);
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "update_signup_grant", targetType: "setting", targetId: "signup_grant", reason: input.reason, before, after });
  revalidatePath("/admin/settings");
  return { ok: true, message: input.enabled ? `New accounts get $${(cents / 100).toFixed(2)}, up to $${(cap / 100).toFixed(2)} a day.` : "Sign-up grant off." };
}

const usernames = (text: string) => text.split(/[\s,]+/).map((u) => u.replace(/^@/, "").toLowerCase()).filter(Boolean);

const GIFT_ERRORS: Record<string, string> = {
  list_changed: "The list changed since you counted it. Count again, then send.",
  too_many: "That's over 200 people. Nothing was sent.",
  no_wallet: "That account has no wallet yet.",
};

/** Sends the free stake to one person, to try it. Giving it twice does nothing. */
export async function sendGiftTo(username: string, reason: string): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  if (needReason(reason)) return fail("Add a reason.");
  await syncNetwork(true);
  const cfg = chainConfig();
  if (!cfg) return fail("The network isn't set up.");
  const { data: p } = await db().from("profiles").select("id").eq("username", username.trim().replace(/^@/, "").toLowerCase()).maybeSingle();
  if (!p) return fail("No account with that username.");
  const { data, error } = await db().rpc("send_stake_gifts", { p_campaign: GIFT_CAMPAIGN, p_cents: GIFT_CENTS, p_days: GIFT_DAYS, p_chain_id: cfg.chain.id, p_only: p.id });
  if (error) return fail(GIFT_ERRORS[error.message] ?? error.message);
  if (Number(data) === 0) return fail("They already have this gift.");
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "send_gift", targetType: "user", targetId: p.id as string, reason, after: { cents: GIFT_CENTS, days: GIFT_DAYS }, userId: p.id as string });
  revalidatePath("/admin/settings");
  return { ok: true, message: `Sent to @${username.trim().replace(/^@/, "")}.` };
}

/** How many people a gift to everyone would reach right now. */
export async function countGift(leaveOut: string): Promise<{ count: number } | { error: string }> {
  const me = await adminForAction("owner");
  if ("error" in me) return { error: me.error };
  const { data, error } = await db().rpc("gift_people", { p_campaign: GIFT_CAMPAIGN, p_leave_out: usernames(leaveOut) });
  return error ? { error: error.message } : { count: ((data ?? []) as unknown[]).length };
}

/** Sends it to everyone counted. If the number has changed since, nothing is sent. */
export async function sendGiftToAll(input: { leaveOut: string; expect: number; reason: string }): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  if (needReason(input.reason)) return fail("Add a reason.");
  await syncNetwork(true);
  const cfg = chainConfig();
  if (!cfg) return fail("The network isn't set up.");
  const { data, error } = await db().rpc("send_stake_gifts", {
    p_campaign: GIFT_CAMPAIGN,
    p_cents: GIFT_CENTS,
    p_days: GIFT_DAYS,
    p_chain_id: cfg.chain.id,
    p_leave_out: usernames(input.leaveOut),
    p_expect: input.expect,
  });
  if (error) return fail(GIFT_ERRORS[error.message] ?? error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "send_gift_all", targetType: "setting", targetId: GIFT_CAMPAIGN, reason: input.reason, after: { people: data, cents: GIFT_CENTS, days: GIFT_DAYS, left_out: usernames(input.leaveOut) } });
  revalidatePath("/admin/settings");
  return { ok: true, message: `Sent to ${data} people. It ends in ${GIFT_DAYS} days.` };
}

/** Marks a room as a founders room, where free stakes can be used. */
export async function setFoundersRoom(roomId: string, on: boolean, reason: string): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  if (needReason(reason)) return fail("Add a reason.");
  const { data, error } = await db().from("rooms").update({ founders: on }).eq("id", roomId).select("id").maybeSingle();
  if (error || !data) return fail(error?.message ?? "Room not found.");
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "founders_room", targetType: "room", targetId: roomId, reason, after: { founders: on }, roomId });
  revalidatePath(`/admin/rooms/${roomId}`);
  return { ok: true, message: on ? "This is a founders room now." : "No longer a founders room." };
}

export async function updateFaucet(input: { enabled: boolean; dollars: string; cooldownHours: string; dailyCapDollars: string; reason: string }): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  if (needReason(input.reason)) return fail("Add a reason.");
  const cents = Math.round(Number(input.dollars) * 100);
  const hours = Number(input.cooldownHours);
  const cap = Math.round(Number(input.dailyCapDollars) * 100);
  if (!Number.isInteger(cents) || cents < 0 || cents > 10000) return fail("A top-up must be $0–$100.");
  if (!Number.isInteger(hours) || hours < 1 || hours > 720) return fail("Cooldown must be 1–720 hours.");
  if (!Number.isInteger(cap) || cap < 0) return fail("Enter a daily cap in dollars.");
  if (input.enabled && (await syncNetwork(true)) !== "testnet") return fail("The faucet hands out test money: it stays off on mainnet.");
  const { data: before } = await db().from("platform_settings").select("faucet_enabled, faucet_cents, faucet_cooldown_hours, faucet_daily_cap_cents").eq("id", true).maybeSingle();
  const after = { faucet_enabled: input.enabled, faucet_cents: cents, faucet_cooldown_hours: hours, faucet_daily_cap_cents: cap };
  const { error } = await db().from("platform_settings").update({ ...after, updated_at: new Date().toISOString() }).eq("id", true);
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "update_faucet", targetType: "setting", targetId: "faucet", reason: input.reason, before, after });
  revalidatePath("/admin/settings");
  revalidatePath("/faucet");
  return { ok: true, message: input.enabled ? `Faucet on: $${(cents / 100).toFixed(2)} every ${hours}h, up to $${(cap / 100).toFixed(2)} a day.` : "Faucet off." };
}

// ── Money out: Rivaly's fees ─────────────────────────────────────────

/** Rivaly's fees from Elysium rooms: collected from the RivalyRooms contract to the treasury it names. */
export async function collectElysiumRivalyFees(reason: string): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  if (needReason(reason)) return fail("Add a reason.");
  const r = await collectElysiumTreasury(db(), me.userId).catch((e) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
  if (!r.ok) return fail(r.error);
  await recordAdminAction({
    adminId: me.userId,
    via: me.via,
    action: "collect_elysium_rivaly_fees",
    targetType: "fees",
    targetId: r.txHash ?? "queued",
    reason,
    after: { cents: r.cents, tx: r.txHash },
  });
  revalidatePath("/admin/finance");
  return {
    ok: true,
    message: r.landed ? `$${(r.cents / 100).toFixed(2)} collected to the treasury.` : `$${(r.cents / 100).toFixed(2)} sent — still confirming on Elysium (checked every minute).`,
  };
}

// ── Admins ───────────────────────────────────────────────────────────

export async function addAdmin(username: string, role: "admin" | "moderator" | "owner"): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  if (!["owner", "admin", "moderator"].includes(role)) return fail("Unknown role.");
  const { data: p } = await db().from("profiles").select("id").eq("username", username.trim().replace(/^@/, "")).maybeSingle();
  if (!p) return fail("No user with that username.");
  const { error } = await db().from("admins").upsert({ user_id: p.id, role, added_by: me.userId });
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: `grant_${role}`, targetType: "admin", targetId: p.id as string, userId: p.id as string });
  revalidatePath("/admin/settings");
  return { ok: true, message: `@${username.replace(/^@/, "")} is now ${role}.` };
}

export async function removeAdmin(userId: string): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  if (userId === me.userId) return fail("You can't remove yourself.");
  const { count } = await db().from("admins").select("user_id", { count: "exact", head: true }).eq("role", "owner");
  const { data: target } = await db().from("admins").select("role").eq("user_id", userId).maybeSingle();
  if (target?.role === "owner" && (count ?? 0) <= 1) return fail("There must always be one owner.");
  const { error } = await db().from("admins").delete().eq("user_id", userId);
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "revoke_admin", targetType: "admin", targetId: userId, before: target, userId });
  revalidatePath("/admin/settings");
  return { ok: true };
}

// ── Rivaly Data: partners & keys ─────────────────────────────────────

export type KeyResult = { ok: true; key: string; prefix: string } | { ok: false; error: string };

export async function createPartner(input: { name: string; contact: string; datasets: string[]; ratePerMin: number }): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  const { DATASETS } = await import("@/lib/data/datasets");
  const name = input.name.trim();
  if (name.length < 2) return fail("Name the partner.");
  const datasets = input.datasets.filter((d) => DATASETS.some((x) => x.id === d));
  const rate = Math.max(1, Math.min(6000, Math.round(input.ratePerMin) || 60));
  const { data, error } = await db().from("data_partners").insert({ name, contact: input.contact.trim() || null, datasets, rate_per_min: rate }).select("id").single();
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "create_data_partner", targetType: "setting", targetId: data.id, after: { name, datasets, rate } });
  revalidatePath("/admin/data");
  return { ok: true, message: `${name} created. Issue them a key.` };
}

export async function updatePartner(id: string, input: { datasets: string[]; ratePerMin: number; active: boolean }): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  const { DATASETS } = await import("@/lib/data/datasets");
  const datasets = input.datasets.filter((d) => DATASETS.some((x) => x.id === d));
  const rate = Math.max(1, Math.min(6000, Math.round(input.ratePerMin) || 60));
  const { data: before } = await db().from("data_partners").select("datasets, rate_per_min, active").eq("id", id).maybeSingle();
  const { error } = await db().from("data_partners").update({ datasets, rate_per_min: rate, active: input.active }).eq("id", id);
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "update_data_partner", targetType: "setting", targetId: id, before, after: { datasets, rate_per_min: rate, active: input.active } });
  revalidatePath("/admin/data");
  return { ok: true, message: "Saved." };
}

/** A new API key for a partner — returned once, only its hash is kept. */
export async function issueKey(partnerId: string): Promise<KeyResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return { ok: false, error: me.error };
  const { newApiKey } = await import("@/lib/data/format");
  const k = newApiKey();
  const { error } = await db().from("data_api_keys").insert({ partner_id: partnerId, prefix: k.prefix, key_hash: k.hash });
  if (error) return { ok: false, error: error.message };
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "issue_data_key", targetType: "setting", targetId: partnerId, after: { prefix: k.prefix } });
  revalidatePath("/admin/data");
  return { ok: true, key: k.key, prefix: k.prefix };
}

export async function revokeKey(keyId: string): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  const { error } = await db().from("data_api_keys").update({ revoked_at: new Date().toISOString() }).eq("id", keyId).is("revoked_at", null);
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "revoke_data_key", targetType: "setting", targetId: keyId });
  revalidatePath("/admin/data");
  return { ok: true, message: "Revoked — it stops working immediately." };
}

export async function setDataMinGroup(n: number, reason: string): Promise<ActionResult> {
  const me = await adminForAction("owner");
  if ("error" in me) return fail(me.error);
  if (needReason(reason)) return fail("Add a reason.");
  if (!Number.isInteger(n) || n < 3 || n > 100) return fail("Choose 3–100 people.");
  const { data: before } = await db().from("platform_settings").select("data_min_group").eq("id", true).maybeSingle();
  const { error } = await db().from("platform_settings").update({ data_min_group: n }).eq("id", true);
  if (error) return fail(error.message);
  await recordAdminAction({ adminId: me.userId, via: me.via, action: "set_data_min_group", targetType: "setting", targetId: "data_min_group", reason, before, after: { data_min_group: n } });
  revalidatePath("/admin/data");
  return { ok: true, message: `Datasets now suppress any group under ${n} people.` };
}
