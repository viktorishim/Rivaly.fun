import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { siteHeaders } from "./site-key";

const READ_TIMEOUT_MS = 10_000;

// A struggling database makes a page fail soon instead of holding the server
// open. Reads only: a write is never cut off half way, because its answer
// would be unknown.
const fetchWithLimit: typeof fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const method = (init?.method ?? "GET").toUpperCase();
  if ((method !== "GET" && method !== "HEAD") || !url.includes("/rest/v1/")) return fetch(input, init);
  const limit = AbortSignal.timeout(READ_TIMEOUT_MS);
  return fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, limit]) : limit });
};

export async function createClient() {
  const cookieStore = await cookies();

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { fetch: fetchWithLimit, headers: siteHeaders() },
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options),
            );
          } catch {
            // setAll called from a Server Component — safe to ignore when
            // middleware is refreshing the session.
          }
        },
      },
    },
  );
}
