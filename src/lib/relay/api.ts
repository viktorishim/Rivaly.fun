// Server-only. The calls Rivaly makes to Relay. The key stays here.

if (typeof window !== "undefined") {
  throw new Error("src/lib/relay/api.ts must never be bundled for the browser.");
}

const BASE = "https://api.relay.link";
const TIMEOUT_MS = 12_000;

export const relayKey = (): string | null => process.env.RELAY_LINK_API_KEY?.trim() || null;

/** Relay said no, or didn't answer. `code` is its own error code, for the log and the message. */
export class RelayError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`Relay: ${code}`);
    this.code = code;
  }
}

/**
 * With the fee covered if Relay will do that right now, and at the ordinary
 * price if it won't: money can always move. Whoever asks reads the price in the
 * answer, so nothing is called free unless it is.
 */
export async function covered<T>(free: boolean, ask: (free: boolean) => Promise<T>): Promise<T> {
  if (!free) return ask(false);
  try {
    return await ask(true);
  } catch (e) {
    if (e instanceof RelayError && ["NO_KEY", "NO_ANSWER", "RATE_LIMITED"].includes(e.code)) throw e;
    console.error("[relay] fee not covered", e instanceof Error ? e.message : "unknown error");
    return ask(false);
  }
}

async function call(path: string, init?: { body: unknown }): Promise<unknown> {
  const key = relayKey();
  if (!key) throw new RelayError("NO_KEY");
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: init ? "POST" : "GET",
      headers: { "x-api-key": key, ...(init ? { "content-type": "application/json" } : {}) },
      body: init ? JSON.stringify(init.body) : undefined,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new RelayError("NO_ANSWER");
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const code = (body as { errorCode?: unknown } | null)?.errorCode;
    throw new RelayError(res.status === 429 ? "RATE_LIMITED" : typeof code === "string" && /^[A-Z0-9_]{1,60}$/.test(code) ? code : `HTTP_${res.status}`);
  }
  return body;
}

export interface RelayApi {
  quote(body: unknown): Promise<unknown>;
  requests(depositAddress: string): Promise<unknown>;
  price(body: unknown): Promise<unknown>;
}

export const relayApi: RelayApi = {
  quote: (body) => call("/quote/v3", { body }),
  requests: (depositAddress) =>
    call(`/requests/v3?${new URLSearchParams({ depositAddress, includePendingRequests: "true", sortBy: "createdAt", sortDirection: "desc", limit: "10" })}`),
  price: (body) => call("/price", { body }),
};
