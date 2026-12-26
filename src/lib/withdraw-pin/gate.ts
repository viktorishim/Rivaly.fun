// Server-only. The withdrawal PIN's rules. lib/chain/send-flow.ts asks this
// before preparing a withdrawal and again before sending it:
//
//   prepare  approveWithdrawal() checks the PIN and approves that one
//            withdrawal (its address, amount and one-time nonce)
//   submit   spendApproval() uses the approval up, once. No approval, no send.
//
// Counting wrong tries, the one-hour lock, the 24-hour wait and the single use
// all happen in the database in one locked row (20261215120000_withdraw_pin.sql).
//
// When something breaks:
//   switch row or table missing  → the PIN is off, withdrawals work as before
//   anything else (database down, no pepper, odd answer) → the withdrawal is
//   refused. A check that can't run never lets money out.

import { createHash } from "node:crypto";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { SendDraft } from "../chain/sends.ts";
import { hashPin, newSalt } from "./hash.ts";
import type { IdentityProof } from "./proof.ts";
import { isPin, type PinStep, type SavePinResult } from "./types.ts";

if (typeof window !== "undefined") {
  throw new Error("src/lib/withdraw-pin/gate.ts must never be bundled for the browser.");
}

type Admin = ReturnType<typeof createAdminClient>;

/** The check itself couldn't run. The withdrawal must be refused. */
export class PinCheckError extends Error {}

export const PIN_CHECK_FAILED = "We couldn't check your PIN, so nothing was sent. Try again in a moment.";

const TABLE_MISSING = new Set(["42P01", "PGRST205"]);

/** On for everyone (`withdraw_pin`), or in test mode for admins only (`withdraw_pin_admins`). */
export async function pinRequired(admin: Admin, userId: string): Promise<boolean> {
  const { data, error } = await admin.from("feature_flags").select("key, enabled").in("key", ["withdraw_pin", "withdraw_pin_admins"]);
  if (error) {
    if (TABLE_MISSING.has(error.code)) return false;
    throw new PinCheckError(`switches: ${error.message}`);
  }
  const on = (key: string) => ((data ?? []) as { key: string; enabled: boolean }[]).some((f) => f.key === key && f.enabled === true);
  if (on("withdraw_pin")) return true;
  if (!on("withdraw_pin_admins")) return false;
  const { data: row, error: adminError } = await admin.from("admins").select("user_id").eq("user_id", userId).maybeSingle();
  if (adminError) throw new PinCheckError(`admins: ${adminError.message}`);
  return row !== null;
}

interface DbAnswer {
  state: string;
  until?: string;
  left?: number;
  salt?: string;
}

async function ask(admin: Admin, fn: string, args: Record<string, unknown>): Promise<DbAnswer> {
  const { data, error } = await admin.rpc(fn, args);
  if (error) throw new PinCheckError(`${fn}: ${error.message}`);
  if (!data || typeof data !== "object" || typeof (data as DbAnswer).state !== "string") throw new PinCheckError(`${fn}: no answer`);
  return data as DbAnswer;
}

/** The steps that stop a withdrawal, from the database's answer. */
function stepFrom(a: DbAnswer): PinStep {
  if (a.state === "none") return { step: "create" };
  if ((a.state === "locked" || a.state === "waiting") && a.until) return { step: a.state, until: a.until };
  if (a.state === "wrong" && typeof a.left === "number") return { step: "enter", left: a.left };
  throw new PinCheckError(`unexpected state "${a.state}"`);
}

/** What the withdraw sheet should show first; null when the PIN is off for them. */
export async function pinStatus(admin: Admin, userId: string): Promise<PinStep | null> {
  if (!(await pinRequired(admin, userId))) return null;
  const a = await ask(admin, "withdraw_pin_state", { p_user: userId });
  return a.state === "ready" ? { step: "enter" } : stepFrom(a);
}

/** Names one withdrawal exactly. The nonce is random per withdrawal, so no two share a fingerprint. */
export function withdrawalFingerprint(d: SendDraft): string {
  const fields = [d.chainId, d.transfers, d.owner, d.to, d.transfer.token, d.transfer.amount, d.transfer.nonce, d.transfer.deadline];
  return createHash("sha256").update(fields.map((f) => String(f).toLowerCase()).join("|")).digest("hex");
}

/** A withdrawal, or the fingerprint of another payment the PIN guards (a tip, lib/tips/flow.ts). */
type Payment = SendDraft | string;
const fingerprintOf = (p: Payment) => (typeof p === "string" ? p : withdrawalFingerprint(p));

/** Null: this withdrawal may go on (PIN right, or PIN off). Otherwise what's needed first. */
export async function approveWithdrawal(admin: Admin, userId: string, draft: Payment, pin: unknown): Promise<PinStep | null> {
  if (!(await pinRequired(admin, userId))) return null;
  const now = await ask(admin, "withdraw_pin_state", { p_user: userId });
  if (now.state !== "ready") return stepFrom(now);
  if (!isPin(pin)) return { step: "enter" };
  if (!now.salt) throw new PinCheckError("no salt");
  const checked = await ask(admin, "check_withdraw_pin", {
    p_user: userId,
    p_hash: await hashPin(userId, pin, now.salt),
    p_withdrawal: fingerprintOf(draft),
  });
  return checked.state === "approved" ? null : stepFrom(checked);
}

/** Null: send it. Otherwise what's needed first. Uses the approval up. */
export async function spendApproval(admin: Admin, userId: string, draft: Payment): Promise<PinStep | null> {
  if (!(await pinRequired(admin, userId))) return null;
  const { data, error } = await admin.rpc("spend_withdraw_approval", { p_user: userId, p_withdrawal: fingerprintOf(draft) });
  if (error) throw new PinCheckError(`spend_withdraw_approval: ${error.message}`);
  if (data === true) return null;
  const a = await ask(admin, "withdraw_pin_state", { p_user: userId });
  return a.state === "ready" ? { step: "enter" } : stepFrom(a);
}

/** Saves a first PIN (usable at once), or with `change` a new one (withdrawals then wait 24 hours). */
export async function savePin(admin: Admin, userId: string, pin: unknown, proof: IdentityProof, change: boolean): Promise<SavePinResult> {
  if (!isPin(pin)) return { ok: false, error: "Your PIN needs to be 4 digits." };
  const salt = newSalt();
  const a = await ask(admin, "set_withdraw_pin", { p_user: userId, p_hash: await hashPin(userId, pin, salt), p_salt: salt, p_proof_at: proof.at.toISOString(), p_change: change });
  if (a.state === "created") return { ok: true, waitUntil: null };
  if (a.state === "waiting" && a.until) return { ok: true, waitUntil: a.until };
  if (a.state === "exists") return { ok: false, hasPin: true, error: "You already have a PIN. Enter it to withdraw." };
  if (a.state === "proof_used") return { ok: false, checkAgain: true, error: "That check was already used. Confirm it's you again." };
  throw new PinCheckError(`unexpected state "${a.state}"`);
}
