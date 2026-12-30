import { createClient as createSupabaseClient } from "@supabase/supabase-js";

// The ONLY file in this codebase that touches SUPABASE_SERVICE_ROLE_KEY.
// Every other table/query in this app goes through RLS via the anon key —
// that's been a deliberate, hard-held line since the very first migration.
//
// There are only a few intentional exceptions:
//
//   1. The Dynamic login bridge (src/app/auth/dynamic-actions.ts) has to
//      create/look up auth.users rows before a session exists at all.
//   2. The TxLINE ingester (src/lib/txline/*) writes matches and
//      match_events, which deliberately have no insert policies — clients
//      must never be able to invent a fixture or a score once rooms hold
//      money, so those tables are read-only to every client and written
//      only by server-side sync jobs.
//   3. The escrow money path (src/app/rooms/actions.ts, src/lib/settlement)
//      writes stake intents, entries and payouts. An entry may only exist
//      after the server has verified its USDC transfer into escrow
//      on-chain, so clients can't write entries at all; the verified user
//      id comes from their session, never from the request body.
//   4. The photo clean-up (src/app/api/cron/expire-photos) marks 60-day-old
//      photo messages and Arena posts expired after deleting their files
//      from Cloudinary. Neither table has an update policy for clients.
//   5. The withdrawal PIN (src/lib/withdraw-pin). No client may read or write
//      a PIN row, so its rules run only here, for the signed-in user's id.
//   6. Deposits from other networks (src/app/wallet/relay-actions.ts) save the
//      address each account was given, for the signed-in user's id.
//   7. The $RIVALY holder check (src/app/holders/actions.ts) saves the outside
//      wallet an account proved is its own and whether it wears the coin, for
//      the signed-in user's id. src/lib/holders/wearers.ts reads who wears one.
//
// Never import this from anywhere else, and never let it anywhere near a
// client component — it bypasses every RLS policy in the database.
const READ_TIMEOUT_MS = 10_000;
const QUICK_MS = 4_000;

// Reads only: a write is never cut off half way, because its answer would be unknown.
const limitedReads = (ms: number): typeof fetch => (input, init) => {
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return fetch(input, init);
  const limit = AbortSignal.timeout(ms);
  return fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, limit]) : limit });
};

/** `quick`: one short try and no repeats, for callers that keep their last answer and ask again on their own clock. */
export function createAdminClient({ quick = false }: { quick?: boolean } = {}) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) {
    throw new Error("Supabase admin client is not configured.");
  }

  return createSupabaseClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    ...(quick ? { db: { retry: false } } : {}),
    global: { fetch: limitedReads(quick ? QUICK_MS : READ_TIMEOUT_MS) },
  });
}
