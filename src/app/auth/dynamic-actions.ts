"use server";

import { verifyDynamicToken } from "@/lib/dynamic-jwt";
import { stepTimer } from "@/lib/server-timing";
import { cookies } from "next/headers";
import { after } from "next/server";
import { grantSignupBonus } from "@/lib/grants/signup";
import { createAdminClient } from "@/lib/supabase/admin";

export type BridgeDynamicSessionResult =
  | { ok: true; hashedToken: string; usernameIsPlaceholder: boolean }
  | { ok: false; error: string };

// The one place a Dynamic login becomes a real Supabase session. Verifies
// Dynamic's token independently (never trusts the client's word for it),
// then mirrors/looks up a matching auth.users row via the admin API —
// profiles.id is a hard FK to auth.users, so this has to create a real
// auth.users row (letting the existing handle_new_user() trigger do the
// rest), not a raw profiles insert. Everything after this one function
// returns is a completely normal Supabase session — same speed, same RLS,
// same everything, forever, as any other user.
export async function bridgeDynamicSession(dynamicJwt: string): Promise<BridgeDynamicSessionResult> {
  // Measures each step (server log only); changes nothing about signing in.
  const timer = stepTimer("sign-in-bridge");
  let dynamicUser;
  try {
    dynamicUser = await verifyDynamicToken(dynamicJwt);
    timer.mark("verify");
  } catch {
    timer.done(false, { at: "verify" });
    return { ok: false, error: "Couldn't verify your login — try again." };
  }

  const admin = createAdminClient();

  const find = () =>
    admin
      .from("profiles")
      .select("id, username_is_placeholder, dynamic_wallet_address")
      .eq("dynamic_user_id", dynamicUser.dynamicUserId)
      .maybeSingle();
  let { data: existing, error: findError } = await find();
  if (!existing && !findError) {
    // Not known by this id: an account from before sign-in moved, given back
    // on an email or wallet they've proved is theirs (the database does it once).
    const { data: claimed, error } = await admin.rpc("claim_retired_sign_in", {
      p_dynamic_user_id: dynamicUser.dynamicUserId,
      p_emails: dynamicUser.verified.emails,
      p_wallets: dynamicUser.verified.wallets,
    });
    findError = error;
    if (claimed) ({ data: existing, error: findError } = await find());
  }
  // A failed read must never look like a new person: that would open a second account.
  if (findError) {
    timer.done(false, { at: "lookup" });
    return { ok: false, error: "Couldn't sign you in — try again." };
  }
  timer.mark("lookup");

  let userId = existing?.id as string | undefined;
  let email = dynamicUser.email;
  const usernameIsPlaceholder = existing?.username_is_placeholder ?? true;

  if (!userId) {
    // First-ever login for this Dynamic user. Wallet-only signups (no
    // email) get a synthetic, never-shown email — profiles has no email
    // column at all; this only ever lives inside auth.users, purely to
    // satisfy the admin API's shape below.
    email = email ?? `${dynamicUser.dynamicUserId}@wallet.users.rivaly.internal`;

    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      user_metadata: {
        dynamic_user_id: dynamicUser.dynamicUserId,
        dynamic_wallet_address: dynamicUser.walletAddress,
      },
    });
    if (createError || !created.user) {
      timer.done(false, { at: "create" });
      if (createError?.code === "email_exists") {
        return { ok: false, error: "That email already has an account. Sign in with the email itself, or with Google." };
      }
      return { ok: false, error: "Couldn't create your account — try again." };
    }
    userId = created.user.id;
    // Where this person first came from (first-party cookie set by the
    // tracker), for acquisition analytics. Best-effort.
    await recordAcquisition(admin, userId).catch(() => undefined);
    timer.mark("create");
  } else {
    // Returning user: always the email on their account, never the one this
    // login carries. The two can differ, and the link below opens the session
    // of whichever account it names.
    const { data: userRow } = await admin.auth.admin.getUserById(userId);
    email = userRow.user?.email ?? null;
    timer.mark("email");
  }

  // Self-healing, not just set-once-at-creation: confirmed via Dynamic's
  // own User Management dashboard that every real test signup so far has a
  // real embedded Solana wallet on Dynamic's side, yet dynamic_wallet_address
  // stayed null on every one of those profiles — the embedded wallet isn't
  // provisioned in time to be in the very first token handle_new_user() saw
  // at account-creation. Every login re-verifies a fresh token, so just
  // keep checking here — the next login after Dynamic finishes provisioning
  // it fills this in for free, no separate backfill job needed. Kicked off
  // here rather than awaited immediately: it writes to a different row
  // (profiles) than generateLink touches (auth.users' session state), so
  // there's no correctness reason for the sign-in to wait on it — it runs
  // alongside generateLink below instead of adding its own latency in front
  // of it. Its own errors were never surfaced even before this change
  // (best-effort), so running it concurrently doesn't change what the
  // caller can observe, only how long it takes.
  //
  // Fills a missing address only — deliberately never repoints an existing
  // one. verifyDynamicToken picks the first Solana credential in the token
  // with no way to tell an embedded wallet from a connected one, so if a
  // token ever carries two, array order would decide which address this
  // writes. That column is now what the whole wallet UI reads for balance,
  // the receive address, and which wallet signs a withdrawal, so silently
  // repointing it would make real funds invisible. Filling a null can't
  // have that effect, and that was the only case this was ever for.
  const walletUpdate =
    dynamicUser.walletAddress && !existing?.dynamic_wallet_address
      ? admin.from("profiles").update({ dynamic_wallet_address: dynamicUser.walletAddress }).eq("id", userId)
      : null;

  if (!email) {
    timer.done(false, { at: "email" });
    return { ok: false, error: "Couldn't sign you in — try again." };
  }

  const [, { data: link, error: linkError }] = await Promise.all([
    walletUpdate ?? Promise.resolve(null),
    admin.auth.admin.generateLink({ type: "magiclink", email }),
  ]);
  timer.mark("link");
  if (linkError || !link) {
    timer.done(false, { at: "link" });
    return { ok: false, error: "Couldn't sign you in — try again." };
  }

  // Sign-up grant (once per account — the database decides): sent after the
  // response so signing in never waits on the chain. The settle cron retries
  // anything this misses (wallet not provisioned yet, welcome wallet low).
  if (dynamicUser.walletAddress || existing?.dynamic_wallet_address) {
    const uid = userId;
    after(() => grantSignupBonus(uid).then(() => undefined, () => undefined));
  }

  // Admin analytics: a sign-in (best-effort — never blocks signing in).
  await admin.from("platform_events").insert({ type: "USER_LOGIN", user_id: userId, source: "app" }).then(() => undefined, () => undefined);
  timer.mark("event");
  timer.done(true, { new: existing ? "no" : "yes" });

  return { ok: true, hashedToken: link.properties.hashed_token, usernameIsPlaceholder };
}

async function recordAcquisition(admin: ReturnType<typeof createAdminClient>, userId: string): Promise<void> {
  const raw = (await cookies()).get("rvl_ft")?.value;
  if (!raw) return;
  const ft = JSON.parse(decodeURIComponent(raw)) as Record<string, unknown>;
  const pick = (k: string, max = 80) => (typeof ft[k] === "string" ? (ft[k] as string).slice(0, max) : null);
  await admin
    .from("profiles")
    .update({
      acquisition: {
        source: pick("source"),
        medium: pick("medium"),
        campaign: pick("campaign"),
        referrer_host: pick("referrer_host", 120),
        landing_path: pick("landing_path", 200)?.split("?")[0] ?? null,
        first_seen: pick("at", 40),
      },
    })
    .eq("id", userId)
    .is("acquisition", null);
}
