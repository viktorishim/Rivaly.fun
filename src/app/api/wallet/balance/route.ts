import { syncNetwork } from "@/lib/chain/network";
import { chainConfig } from "@/lib/chain/config";
import { chainReader } from "@/lib/chain/server";
import { usdcCents } from "@/lib/chain/stakes";
import { relayKey } from "@/lib/relay/api";
import { relayFits, relaySwitches, type RelaySwitches } from "@/lib/relay/flow";
import { createAdminClient } from "@/lib/supabase/admin";

// Balance reads for the browser: an Elysium wallet's USDC, read on the
// server (it holds the chain settings). Deliberately narrow — one question,
// "what does this address hold?", never a general RPC pass-through — and
// rate-limited per visitor. Balances are public on-chain anyway.

const PER_MINUTE = 60;
const hits = new Map<string, { count: number; resetAt: number }>();
const inFlight = new Map<string, Promise<{ usdc: number; sol: number }>>();

function limited(ip: string): boolean {
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || now > h.resetAt) {
    hits.set(ip, { count: 1, resetAt: now + 60_000 });
    if (hits.size > 5000) for (const [k, v] of hits) if (now > v.resetAt) hits.delete(k);
    return false;
  }
  h.count++;
  return h.count > PER_MINUTE;
}

// Its USDC, read from the chain. It never needs gas of its own (the
// relayer pays), so there's no second balance to show.
async function read(address: string) {
  const cfg = chainConfig();
  if (!cfg) throw new Error("Elysium isn't configured");
  const cents = await usdcCents(chainReader(), cfg, address as `0x${string}`);
  return { usdc: cents / 100, sol: 0 };
}

// Whether Deposit and Withdraw offer other networks. Read at most every 30
// seconds, and never the reason a balance fails.
const RELAY_OFF: RelaySwitches = { deposits: false, withdrawals: false };
let relay = { ...RELAY_OFF, readAt: 0 };
async function relayOffered(): Promise<RelaySwitches> {
  if (!relayKey() || !relayFits(chainConfig())) return RELAY_OFF;
  if (Date.now() - relay.readAt > 30_000) relay = { ...(await relaySwitches(createAdminClient()).catch(() => RELAY_OFF)), readAt: Date.now() };
  return relay;
}

export async function GET(request: Request) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  if (limited(ip)) return Response.json({ error: "slow down" }, { status: 429 });

  const address = new URL(request.url).searchParams.get("address") ?? "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return Response.json({ error: "not a wallet address" }, { status: 400 });
  const network = await syncNetwork();
  if (!chainConfig()) return Response.json({ error: "not available" }, { status: 400 });

  // Several parts of a page asking at once share one read.
  const key = `${network}:${address}`;
  let pending = inFlight.get(key);
  if (!pending) {
    pending = read(address).finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
  }
  try {
    const [balances, offered] = await Promise.all([pending, network === "mainnet" ? relayOffered() : RELAY_OFF]);
    // Balances move with every stake and payout — never cached.
    return Response.json({ ...balances, network, otherNetworks: offered.deposits, withdrawNetworks: offered.withdrawals }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "balance unavailable" }, { status: 502 });
  }
}
