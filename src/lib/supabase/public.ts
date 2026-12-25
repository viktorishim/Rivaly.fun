import { createClient } from "@supabase/supabase-js";
import { readGate } from "@/lib/read-gate";
import { siteHeaders } from "./site-key";

const TIMEOUT_MS = 8_000;

// Per server, whoever is asking. A page needs about ten reads at most.
const through = readGate({ most: 24, restAfter: 6, restMs: 3_000 });

/**
 * Reads of public data that are the same for every visitor: the anon key, no
 * cookies. No automatic retries and a time limit, because the callers keep
 * their last good copy (lib/shared-read.ts) and try again on their own clock.
 * Null when Supabase isn't configured.
 */
export function publicClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false },
    db: { retry: false },
    global: {
      headers: siteHeaders(),
      fetch: (input, init) => {
        const limit = AbortSignal.timeout(TIMEOUT_MS);
        return through(() => fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, limit]) : limit }));
      },
    },
  });
}
