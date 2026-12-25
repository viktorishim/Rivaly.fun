import { compactVerify, createLocalJWKSet, decodeProtectedHeader, errors, type JSONWebKeySet } from "jose";
import { allowance } from "../allowance.ts";

// Every session is signed by the auth server, and its public key is enough to
// tell a real signature from a made-up one. Checking here first means a
// made-up session is turned away without asking the auth server or the
// database about it. This only ever says "made up" when it is certain: an
// expired session, a key it hasn't seen, or no key yet are all left to the
// auth server, which still has the final word on who someone is.

export type SessionCheck = "none" | "signed" | "made-up" | "unsure";
interface Cookie {
  name: string;
  value: string;
}

const KEYS_KEPT_MS = 10 * 60_000;
const KEYS_RETRY_MS = 5_000;
const KEYS_WAIT_MS = 5_000;
const PREFIX = "base64-";

/** The session cookie's name, as the Supabase client derives it from the project's address. */
export const sessionCookieName = (supabaseUrl: string) => `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;

/** The access token inside the session cookie, whole or split in parts. */
export function sessionToken(cookies: Cookie[], name: string): string | null {
  const value = (key: string) => cookies.find((c) => c.name === key)?.value;
  let text = value(name);
  if (text === undefined) {
    const parts: string[] = [];
    for (let i = 0, part = value(`${name}.0`); part !== undefined; part = value(`${name}.${++i}`)) parts.push(part);
    text = parts.join("");
  }
  if (!text) return null;
  try {
    const json = text.startsWith(PREFIX) ? new TextDecoder().decode(Uint8Array.from(atob(text.slice(PREFIX.length).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))) : text;
    const token = (JSON.parse(json) as { access_token?: unknown } | null)?.access_token;
    return typeof token === "string" ? token : null;
  } catch {
    return null;
  }
}

export function sessionChecker(readKeys: () => Promise<JSONWebKeySet>, { now = Date.now, mayBeUnsure = allowance(300, 10_000, now) }: { now?: () => number; mayBeUnsure?: () => boolean } = {}) {
  let keys: { set: ReturnType<typeof createLocalJWKSet>; ids: Set<string> } | null = null;
  let nextRead = 0;

  // Read behind the request, so nobody waits for it.
  const refresh = () => {
    if (now() < nextRead) return;
    nextRead = now() + KEYS_RETRY_MS;
    readKeys().then(
      (set) => {
        keys = { set: createLocalJWKSet(set), ids: new Set(set.keys.flatMap((k) => (k.kid ? [k.kid] : []))) };
        nextRead = now() + KEYS_KEPT_MS;
      },
      () => undefined,
    );
  };

  const check = async (token: string): Promise<SessionCheck> => {
    let kid: string | undefined;
    try {
      kid = decodeProtectedHeader(token).kid;
    } catch {
      return "made-up"; // not a token at all
    }
    if (!keys || !kid || !keys.ids.has(kid)) return "unsure";
    try {
      await compactVerify(token, keys.set);
      return "signed";
    } catch (e) {
      return e instanceof errors.JWSSignatureVerificationFailed || e instanceof errors.JWSInvalid ? "made-up" : "unsure";
    }
  };

  /** Whether to go on and ask the auth server about this request's session. */
  return async (cookies: Cookie[], name: string): Promise<{ ask: boolean; check: SessionCheck }> => {
    const token = sessionToken(cookies, name);
    if (!token) return { ask: true, check: "none" }; // nothing to ask about: the client makes no call
    refresh();
    const result = await check(token);
    return { ask: result === "signed" || (result === "unsure" && mayBeUnsure()), check: result };
  };
}

export const checkSession = sessionChecker(async () => {
  const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/.well-known/jwks.json`, { signal: AbortSignal.timeout(KEYS_WAIT_MS) });
  if (!res.ok) throw new Error(`keys: ${res.status}`);
  const set = (await res.json()) as JSONWebKeySet;
  if (!Array.isArray(set?.keys)) throw new Error("no keys");
  return set;
});
