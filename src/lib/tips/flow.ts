// Server-only. Tips between Rivaly accounts. app/tips/actions.ts works out who
// is asking from the session; the rest is here.
//
//   prepare  finds the other person's wallet, fixes the amount, fee, nonce and
//            deadline, and checks the sender's PIN for exactly this tip
//   submit   the signed draft comes back; every field is checked again, the
//            tip is recorded (the daily limit is applied there, in one locked
//            step), the PIN approval is used up, and the relayer sends it
//
// A tip belongs to an account, never to a name or an address the browser sent:
// the wallet is read from the person's profile both times. Once the queue
// reports the transaction, the database finishes the tip, tells the other
// person and adds the chat line (supabase/migrations/20261226120000_tips.sql).

import { createHash } from "node:crypto";
import { getAbiItem, type Address, type Hex, type Log } from "viem";
import type { createAdminClient } from "@/lib/supabase/admin";
import { rivalyRoomsAbi, rivalyTipsAbi } from "../chain/abi.ts";
import { centsToUnits, chainConfig, historyFromBlock, PERMIT2_ADDRESS, type ChainConfig } from "../chain/config.ts";
import { eventLogs } from "../chain/history.ts";
import { settleJob } from "../chain/queue.ts";
import { permitUsed, pinGate } from "../chain/send-flow.ts";
import { SendError } from "../chain/sends.ts";
import { chainReader, verifyUserSignature } from "../chain/server.ts";
import { evmAddress, queueDeps } from "../chain/stake-flow.ts";
import { usdcCents } from "../chain/stakes.ts";
import { giftHold } from "../gifts/hold.ts";
import { approveWithdrawal, spendApproval } from "../withdraw-pin/gate.ts";
import type { PinStep } from "../withdraw-pin/types.ts";
import { draftTip, encodeTipCall, tipDraftFromJson, tipDraftToJson, tipKey, tipMessages, type TipDraft, type TipSignatures } from "./draft.ts";
import { TIP_DAILY_CENTS, TIP_NOTE_MAX, tipAmountProblem, tipFeeCents } from "./money.ts";

if (typeof window !== "undefined") {
  throw new Error("src/lib/tips/flow.ts must never be bundled for the browser.");
}

type Admin = ReturnType<typeof createAdminClient>;

export const TIPS_FLAG = "tips";
export const TIPS_ADMINS_FLAG = "tips_admins";
export const TIPS_OFF = "Tips aren't available right now.";
const RETRY = "Couldn't send that. Try again.";
const CONFIRMING = "Your tip is still confirming. Your balance will update in a moment.";
const CHECK_FIRST = "We're not sure your tip went through. Check your wallet before you send another.";
const TOO_MANY = "You've picked a lot of people today. Try again tomorrow.";
const CANT_RECEIVE = "They can't receive tips yet.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PrepareTipResult = { ok: true; draft: unknown } | { ok: false; error: string; pin?: PinStep };
export type TipResult = { ok: true; tipId: string; txHash: string } | { ok: false; error: string; pending?: boolean; pin?: PinStep };

export interface Sender {
  userId: string;
  wallet: Address;
}
export interface TipTo {
  toId: string;
  /** What the sender pays, fee included. */
  paidCents: number;
}

/** The database's word for why a tip can't go, as a sentence. */
const PROBLEMS: Record<string, string> = {
  bad_person: "You can't tip yourself.",
  too_small: tipAmountProblem(0, null)!,
  too_big: tipAmountProblem(Number.MAX_SAFE_INTEGER, null)!,
  daily_limit: `You've reached today's limit for tips ($${TIP_DAILY_CENTS / 100}, or 20 tips).`,
  sender_restricted: "Your account can't send tips right now.",
  cant_receive: CANT_RECEIVE,
  wallet_changed: CANT_RECEIVE,
};
const problemText = (word: string) => Object.entries(PROBLEMS).find(([k]) => word.includes(k))?.[1] ?? null;

/** The switches, for everyone and for admins. Money paused, or anything unreadable, counts as off. */
export async function tipFlags(db: Pick<Admin, "from">): Promise<{ everyone: boolean; admins: boolean }> {
  const { data, error } = await db.from("feature_flags").select("key, enabled").in("key", [TIPS_FLAG, TIPS_ADMINS_FLAG, "money_paused"]);
  if (error || !data) return { everyone: false, admins: false };
  const on = (key: string) => (data as { key: string; enabled: boolean }[]).some((f) => f.key === key && f.enabled === true);
  return on("money_paused") ? { everyone: false, admins: false } : { everyone: on(TIPS_FLAG), admins: on(TIPS_ADMINS_FLAG) };
}

/** Whether this account may tip. `userId` must come from the session. */
export async function tipsOn(db: Pick<Admin, "from">, userId: string): Promise<boolean> {
  const { everyone, admins } = await tipFlags(db);
  if (everyone || !admins) return everyone;
  const { data, error } = await db.from("admins").select("user_id").eq("user_id", userId).maybeSingle();
  return !error && !!data;
}

/** This network's settings, once RivalyTips is deployed on it. */
export function tipsChain(): (ChainConfig & { tips: Address }) | null {
  const cfg = chainConfig();
  return cfg?.tips ? { ...cfg, tips: cfg.tips } : null;
}

// When each contract was last checked by this server, so it isn't asked on every tip.
const checked = new Map<string, number>();
const CHECK_AGAIN_MS = 10 * 60_000;

/**
 * Whether the address in the settings really is RivalyTips for this network's
 * USDC and rooms, and still pays the treasury rooms pays. A call to an address with no contract "succeeds" and moves
 * nothing, so a mistyped setting would report tips that never happened.
 */
async function isTipsContract(cfg: ChainConfig & { tips: Address }): Promise<boolean> {
  const key = [cfg.chain.id, cfg.tips, cfg.usdc, cfg.rooms].join().toLowerCase();
  if (Date.now() - (checked.get(key) ?? -Infinity) < CHECK_AGAIN_MS) return true;
  try {
    const read = (functionName: "USDC" | "PERMIT2" | "ROOMS" | "TREASURY") => chainReader().readContract({ address: cfg.tips, abi: rivalyTipsAbi, functionName });
    const [usdc, permit2, rooms, treasury, roomsTreasury, maxFee] = await Promise.all([read("USDC"), read("PERMIT2"), read("ROOMS"), read("TREASURY"), chainReader().readContract({ address: cfg.rooms, abi: rivalyRoomsAbi, functionName: "treasury" }), chainReader().readContract({ address: cfg.tips, abi: rivalyTipsAbi, functionName: "MAX_FEE_BPS" })]);
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    if (!same(usdc, cfg.usdc) || !same(permit2, PERMIT2_ADDRESS) || !same(rooms, cfg.rooms) || !same(treasury, roomsTreasury) || maxFee !== BigInt(500)) throw new Error("the contract at this address has other settings");
    checked.set(key, Date.now());
    return true;
  } catch (e) {
    console.error("[tips] contract check failed", e instanceof Error ? e.message.slice(0, 200) : e);
    return false;
  }
}

/**
 * The transaction that paid this signed tip, or null. Anyone may submit a
 * signed tip, so it may not be ours; and a used nonce proves nothing, because
 * its owner can cancel it. Only the contract's own event says it was paid.
 */
async function paidTip(cfg: ChainConfig & { tips: Address }, t: { from: Address; to: string; amountCents: number; feeCents: number; nonce: bigint }): Promise<Hex | null> {
  if (!(await permitUsed(t.from, t.nonce))) return null;
  const reader = chainReader();
  const latest = await reader.getBlockNumber({ cacheTime: 0 });
  const logs = await eventLogs(reader, { address: cfg.tips, event: getAbiItem({ abi: rivalyTipsAbi, name: "Tipped" }), args: { from: t.from, nonce: t.nonce } }, historyFromBlock(cfg.chain.id) ?? BigInt(0), latest);
  for (const log of logs as (Log & { args: { to: Address; amount: bigint; fee: bigint } })[]) {
    if (log.args.to.toLowerCase() === t.to.toLowerCase() && log.args.amount === centsToUnits(t.amountCents) && log.args.fee === centsToUnits(t.feeCents)) return log.transactionHash;
  }
  return null;
}

const markSent = (admin: Admin, tipId: string, txHash: Hex) => admin.from("tips").update({ status: "sent", tx_hash: txHash, sent_at: new Date().toISOString() }).eq("id", tipId).neq("status", "sent");

/**
 * Tips our own transaction didn't deliver, checked against the chain (settlement
 * cron): one that someone else submitted, or that landed after the sender stopped
 * waiting, is finished here. A signature lasts ten minutes, so an hour is plenty.
 */
export async function recoverTips(admin: Admin): Promise<number> {
  const cfg = tipsChain();
  if (!cfg) return 0;
  const { data, error } = await admin
    .from("tips")
    .select("id, from_wallet, to_wallet, amount_cents, fee_cents, queue_key")
    .eq("chain_id", cfg.chain.id)
    .eq("status", "failed")
    .gt("created_at", new Date(Date.now() - 60 * 60_000).toISOString())
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  let found = 0;
  for (const t of data ?? []) {
    try {
      const paid = await paidTip(cfg, { from: t.from_wallet as Address, to: t.to_wallet, amountCents: Number(t.amount_cents), feeCents: Number(t.fee_cents), nonce: BigInt(`0x${String(t.queue_key).split(":")[2]}`) });
      if (!paid) continue;
      await markSent(admin, t.id, paid);
      found++;
    } catch (e) {
      console.error("[tips] recover", t.id, e instanceof Error ? e.message.slice(0, 200) : e);
    }
  }
  return found;
}

async function walletOf(admin: Admin, userId: unknown): Promise<Address | null> {
  if (typeof userId !== "string" || !UUID.test(userId)) return null;
  const { data, error } = await admin.from("profiles").select("evm_wallet_address").eq("id", userId).maybeSingle();
  return error ? null : evmAddress(data?.evm_wallet_address);
}

/** Names one tip exactly, for the PIN. Never equal to a withdrawal's. */
function tipFingerprint(d: TipDraft): string {
  const fields = ["tip", d.chainId, d.tips, d.token, d.owner, d.to, d.amountCents, d.feeCents, d.nonce, d.deadline];
  return createHash("sha256").update(fields.map((f) => String(f).toLowerCase()).join("|")).digest("hex");
}

/** One line, at most 80 characters, with nothing invisible that could reorder or break the text around it. */
function cleanNote(note: string): string {
  const plain = note.toWellFormed().replace(/\s+/g, " ").replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "");
  return [...plain.trim()].slice(0, TIP_NOTE_MAX).join("").trim();
}

export async function prepareTip(admin: Admin, me: Sender, tip: TipTo, pin?: unknown): Promise<PrepareTipResult> {
  const cfg = tipsChain();
  if (!cfg || !(await tipsOn(admin, me.userId))) return { ok: false, error: TIPS_OFF };
  if (!(await isTipsContract(cfg))) return { ok: false, error: TIPS_OFF };
  const to = await walletOf(admin, tip.toId);
  if (!to) return { ok: false, error: CANT_RECEIVE };
  const { data: problem, error } = await admin.rpc("tip_problem", { p_from: me.userId, p_to: tip.toId, p_amount_cents: tip.paidCents });
  if (error) return { ok: false, error: RETRY };
  if (problem) return { ok: false, error: problemText(String(problem)) ?? RETRY };
  let draft: TipDraft;
  try {
    draft = await draftTip(chainReader(), cfg, me.wallet, to, tip.paidCents);
  } catch (e) {
    if (e instanceof SendError) return { ok: false, error: e.message };
    console.error("[tips] prepare failed", e);
    return { ok: false, error: RETRY };
  }
  const held = await giftHold(admin, me.userId, tip.paidCents, () => usdcCents(chainReader(), cfg, me.wallet));
  if (held) return { ok: false, error: held };
  // Last, so a tip that couldn't go anyway never costs a PIN try.
  const stopped = await pinGate(() => approveWithdrawal(admin, me.userId, tipFingerprint(draft), pin));
  if (stopped) return { ok: false, ...stopped };
  // The draft names the other person's wallet, so how many people one account can prepare for is capped.
  const { data: may, error: lookupError } = await admin.rpc("tip_lookup", { p_from: me.userId, p_to: tip.toId });
  if (lookupError || may !== true) return { ok: false, error: lookupError ? RETRY : TOO_MANY };
  return { ok: true, draft: tipDraftToJson(draft) };
}

export async function submitTip(admin: Admin, me: Sender, tip: { toId: string; note?: string | null; roomId?: string | null }, draftJson: unknown, sigs: TipSignatures): Promise<TipResult> {
  const cfg = tipsChain();
  if (!cfg || !(await tipsOn(admin, me.userId))) return { ok: false, error: TIPS_OFF };
  if (!(await isTipsContract(cfg))) return { ok: false, error: TIPS_OFF };
  let d: TipDraft;
  try {
    d = tipDraftFromJson(draftJson);
  } catch {
    return { ok: false, error: RETRY };
  }
  // Every field the relayer will submit is checked against these two people and this deployment.
  const to = await walletOf(admin, tip.toId);
  if (!to) return { ok: false, error: CANT_RECEIVE };
  const paidCents = Number(d?.amountCents) + Number(d?.feeCents);
  const same = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
  if (
    d?.chainId !== cfg.chain.id ||
    !same(d.tips, cfg.tips) ||
    !same(d.token, cfg.usdc) ||
    !same(d.owner, me.wallet) ||
    !same(d.to, to) ||
    typeof d.nonce !== "bigint" ||
    typeof d.deadline !== "bigint" ||
    tipAmountProblem(paidCents, null) !== null ||
    d.feeCents !== tipFeeCents(paidCents) ||
    d.amountCents !== paidCents - d.feeCents
  ) {
    return { ok: false, error: RETRY };
  }
  if (Number(d.deadline) <= Date.now() / 1000) return { ok: false, error: "That took too long. Try again." };
  if (typeof sigs?.tip !== "string") return { ok: false, error: "Your wallet didn't sign. Try again." };
  const msgs = tipMessages(d);
  const signed =
    (await verifyUserSignature(msgs.tip, me.wallet, sigs.tip)) &&
    (!msgs.usdcPermit || (typeof sigs.usdcPermit === "string" && (await verifyUserSignature(msgs.usdcPermit, me.wallet, sigs.usdcPermit))));
  if (!signed) return { ok: false, error: "Your wallet's signature didn't match. Try again." };
  if ((await usdcCents(chainReader(), cfg, me.wallet)) < paidCents) return { ok: false, error: tipAmountProblem(paidCents, 0)! };

  let data: Hex;
  try {
    data = encodeTipCall(d, sigs);
  } catch {
    return { ok: false, error: RETRY };
  }

  const held = await giftHold(admin, me.userId, paidCents, () => usdcCents(chainReader(), cfg, me.wallet));
  if (held) return { ok: false, error: held };

  const key = tipKey(me.wallet, d.nonce);
  const note = typeof tip.note === "string" ? cleanNote(tip.note) : "";
  const { data: made, error } = await admin.rpc("start_tip", {
    p_from: me.userId,
    p_to: tip.toId,
    p_from_wallet: me.wallet,
    p_to_wallet: d.to,
    p_amount_cents: d.amountCents,
    p_fee_cents: d.feeCents,
    p_note: note || null,
    p_room: typeof tip.roomId === "string" && UUID.test(tip.roomId) ? tip.roomId : null,
    p_chain_id: d.chainId,
    p_queue_key: key,
  });
  if (error) {
    // The same signed tip sent again (a lost answer, a double tap): report the first one.
    if (error.code === "23505") {
      const { data: first } = await admin.from("tips").select("id, status, tx_hash").eq("queue_key", key).maybeSingle();
      if (first?.status === "sent" && first.tx_hash) return { ok: true, tipId: first.id as string, txHash: first.tx_hash as string };
      return { ok: false, pending: true, error: first?.status === "sending" ? CONFIRMING : CHECK_FIRST };
    }
    const known = problemText(error.message);
    if (!known) console.error("[tips] start_tip", error.message);
    return { ok: false, error: known ?? RETRY };
  }
  const tipId = String(made);

  // Last check before money moves. A refusal takes the record back out, so it doesn't count towards the day.
  const stopped = await pinGate(() => spendApproval(admin, me.userId, tipFingerprint(d)));
  if (stopped) {
    await admin.from("tips").delete().eq("id", tipId);
    return { ok: false, ...stopped };
  }

  let row: Awaited<ReturnType<typeof settleJob>>;
  try {
    row = await settleJob(queueDeps(admin), { key, role: "relayer", kind: "tip", to: cfg.tips, data, userId: me.userId, ref: { tip_id: tipId, to: d.to, amount_cents: d.amountCents, fee_cents: d.feeCents } });
  } catch (e) {
    // It may be in the queue, or not: never invite a second tip while that's unknown.
    console.error("[tips] queue failed", e instanceof Error ? e.message : e);
    return { ok: false, pending: true, error: CHECK_FIRST };
  }
  if (row.status === "confirmed" && row.tx_hash) return { ok: true, tipId, txHash: row.tx_hash };
  if (row.status === "reverted" || row.status === "cancelled") {
    // A copy of this tip may have landed first. Only say nothing moved if the signed nonce is unused.
    try {
      const paid = await paidTip(cfg, { from: me.wallet, to: d.to, amountCents: d.amountCents, feeCents: d.feeCents, nonce: d.nonce });
      if (paid) {
        await markSent(admin, tipId, paid);
        return { ok: true, tipId, txHash: paid };
      }
      if (!(await permitUsed(me.wallet, d.nonce))) return { ok: false, error: "The tip didn't go through. Nothing left your wallet." };
    } catch (e) {
      console.error("[tips] couldn't check the chain", e instanceof Error ? e.message.slice(0, 200) : e);
    }
    return { ok: false, pending: true, error: CHECK_FIRST };
  }
  return { ok: false, pending: true, error: CONFIRMING };
}

export interface TipPerson {
  id: string;
  username: string;
  name: string;
  avatar: string | null;
  /** Settled rooms against each other, when there are any. */
  score?: { wins: number; losses: number };
  /** False while they have no wallet yet. */
  ready: boolean;
}

type PersonRow = { id: string; username: string; display_name: string; avatar_url: string | null };
const person = (p: PersonRow, ready: boolean): TipPerson => ({ id: p.id, username: p.username, name: p.display_name, avatar: p.avatar_url, ready });

/** People whose username or name starts with this; without a term, the people you've tipped or played lately. */
export async function findPeople(admin: Admin, userId: string, term: string): Promise<TipPerson[]> {
  const t = term.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}_ ]/gu, "").trim().slice(0, 30);
  if (!t) {
    const { data } = await admin.rpc("tip_people", { p_user: userId });
    return ((data ?? []) as (PersonRow & { wins: number; losses: number })[]).map((p) => ({ ...person(p, true), score: p.wins + p.losses > 0 ? { wins: p.wins, losses: p.losses } : undefined }));
  }
  const like = `"${t.replaceAll("_", "\\\\_")}%"`;
  const { data } = await admin
    .from("profiles")
    .select("id, username, display_name, avatar_url, evm_wallet_address")
    .or(`username.ilike.${like},display_name.ilike.${like}`)
    .eq("username_is_placeholder", false)
    .is("banned_at", null)
    .neq("id", userId)
    .order("follower_count", { ascending: false })
    .limit(8);
  const list = ((data ?? []) as (PersonRow & { evm_wallet_address: string | null })[]).map((p) => person(p, evmAddress(p.evm_wallet_address) !== null));
  // The exact username first, so a popular lookalike never sits above it.
  return list.sort((a, b) => Number(b.username === t) - Number(a.username === t));
}

/** One person as they are now, for a tip opened from their profile or a message. */
export async function personById(admin: Admin, id: string): Promise<TipPerson | null> {
  if (!UUID.test(id)) return null;
  const { data } = await admin.from("profiles").select("id, username, display_name, avatar_url, evm_wallet_address").eq("id", id).maybeSingle();
  return data ? person(data as PersonRow, evmAddress(data.evm_wallet_address) !== null) : null;
}

export interface TipSlip {
  id: string;
  amountCents: number;
  note: string | null;
  sentAt: string;
  txHash: string | null;
  from: TipPerson | null;
}

/** A tip as the person who got it sees it. Null for anyone else. */
export async function readSlip(admin: Admin, userId: string, tipId: string): Promise<TipSlip | null> {
  if (!UUID.test(tipId)) return null;
  const { data } = await admin
    .from("tips")
    .select("id, amount_cents, note, sent_at, tx_hash, from:profiles!tips_from_id_fkey(id, username, display_name, avatar_url, evm_wallet_address)")
    .eq("id", tipId)
    .eq("to_id", userId)
    .eq("status", "sent")
    .maybeSingle();
  if (!data) return null;
  const from = data.from as unknown as (PersonRow & { evm_wallet_address: string | null }) | null;
  return { id: data.id, amountCents: Number(data.amount_cents), note: data.note, sentAt: data.sent_at, txHash: data.tx_hash, from: from && person(from, from.evm_wallet_address !== null) };
}

/** The tips behind these transactions, for the wallet's history: who was on the other side. */
export async function tipsByTx(admin: Admin, userId: string, hashes: string[]): Promise<Map<string, { sent: boolean; username: string | null }>> {
  const found = new Map<string, { sent: boolean; username: string | null }>();
  if (hashes.length === 0) return found;
  const { data } = await admin
    .from("tips")
    .select("tx_hash, from_id, from:profiles!tips_from_id_fkey(username), to:profiles!tips_to_id_fkey(username)")
    .or(`from_id.eq.${userId},to_id.eq.${userId}`)
    .in("tx_hash", hashes);
  for (const t of (data ?? []) as unknown as { tx_hash: string; from_id: string | null; from: { username: string } | null; to: { username: string } | null }[]) {
    const sent = t.from_id === userId;
    found.set(t.tx_hash.toLowerCase(), { sent, username: (sent ? t.to : t.from)?.username ?? null });
  }
  return found;
}
