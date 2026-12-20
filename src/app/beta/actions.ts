"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { CODE_EXAMPLE, readCode } from "@/lib/beta/code";

export type RedeemResult = { ok: true } | { ok: false; error: string; signIn?: boolean };

const WHY: Record<string, string> = {
  unknown: "We don't recognise that code. Check it against the message you got.",
  used: "That code has already been used. Each one works once, for one account.",
  cancelled: "That code was cancelled. Ask whoever sent it for a new one.",
  expired: "That code has expired. Ask whoever sent it for a new one.",
  slow: "Too many tries. Wait an hour, then try again.",
};

/** Uses up an access code for the signed-in account (redeem_beta_code settles every race). */
export async function redeemBetaCode(text: string): Promise<RedeemResult> {
  const code = readCode(String(text ?? ""));
  if (!code) return { ok: false, error: `That isn't a full code. It looks like ${CODE_EXAMPLE}.` };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Sign in first, then enter your code.", signIn: true };
  const { data, error } = await createAdminClient().rpc("redeem_beta_code", { p_user: user.id, p_code: code });
  if (error) {
    console.error("[beta] redeem failed", error.message);
    return { ok: false, error: "Couldn't check that code. Try again in a moment." };
  }
  if (data === "in" || data === "already") return { ok: true };
  return { ok: false, error: WHY[data as string] ?? "Couldn't check that code. Try again in a moment." };
}
