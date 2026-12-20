// How the server reaches the chain: the configured provider first, the
// network's own endpoint if that one refuses, errors or doesn't answer.
//
// Safe for sending too: a transaction is signed once and its hash saved before
// it goes out, so handing the same one to a second endpoint can't send it twice.

import { fallback, http, type Transport } from "viem";
import type { ChainConfig } from "./config.ts";

/** With a backup waiting, a provider that doesn't answer isn't worth a long wait. */
const PROVIDER_TIMEOUT_MS = 5_000;

export function chainTransport({ chain, rpcUrl }: Pick<ChainConfig, "chain" | "rpcUrl">): Transport {
  const own = chain.rpcUrls.default.http[0];
  const last = http(own, { retryCount: 2, timeout: 15_000 });
  if (rpcUrl === own) return last;
  return fallback([http(rpcUrl, { retryCount: 0, timeout: PROVIDER_TIMEOUT_MS }), last], { retryCount: 0 });
}
