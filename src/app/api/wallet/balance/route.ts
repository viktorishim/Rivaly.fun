import { syncNetwork } from "@/lib/chain/network";
import { chainConfig } from "@/lib/chain/config";
import { chainReader } from "@/lib/chain/server";
import { usdcCents } from "@/lib/chain/stakes";
import { relayKey } from "@/lib/relay/api";
import { signedInUser } from "@/app/wallet/relay-session";
import { adminWallets, relayFits, relayFlags, relaySwitches, type RelaySwitches } from "@/lib/relay/flow";
import { tipFlags, tipsChain, tipsOn } from "@/lib/tips/flow";
import { createAdminClient } from "@/lib/supabase/admin";
import { allowance } from "@/lib/allowance";

// Balance reads for the browser: an Elysium wallet's USDC, read on the
// server (it holds the chain settings). Deliberately narrow — one question,
// "what does this address hold?", never a general RPC pass-through — and
// rate-limited per visitor. Balances are public on-chain anyway.

const PER_MINUTE = 60;
const hits = new Map<string, { count: number; resetAt: number }>();
// Per server, whoever is asking. Far above real use.
const mayRead = allowance(300, 10_000);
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

// Whether Deposit and Withdraw offer other networks. The switches are read at
// most every 30 seconds, and are never the reason a balance fails. While only
// admins have it, an admin's wallet is asked about too, and the answer then
// depends on who is signed in, not on the address in the request.
const RELAY_OFF: RelaySwitches = { deposits: false, withdrawals: false };
let relay = { ...RELAY_OFF, testers: [] as string[], readAt: 0 };
async function relayOffered(address: string): Promise<RelaySwitches> {
  if (!relayKey() || !relayFits(chainConfig())) return RELAY_OFF;
  const db = createAdminClient();
  try {
    if (Date.now() - relay.readAt > 30_000) {
      const { admins, ...everyone } = await relayFlags(db);
      relay = { ...everyone, testers: admins ? await adminWallets(db) : [], readAt: Date.now() };
    }
    if (relay.testers.includes(address.toLowerCase())) return await relaySwitches(db, await signedInUser());
    return { deposits: relay.deposits, withdrawals: relay.withdrawals };
  } catch {
    return RELAY_OFF;
  }
}

// Whether this account sees Tip: the same way, on its own switches.
let tips = { everyone: false, testers: [] as string[], readAt: 0 };
async function tipsOffered(address: string): Promise<boolean> {
  if (!tipsChain()) return false;
  try {
    const db = createAdminClient();
    if (Date.now() - tips.readAt > 30_000) {
      const { everyone, admins } = await tipFlags(db);
      tips = { everyone, testers: admins && !everyone ? await adminWallets(db) : [], readAt: Date.now() };
    }
    if (tips.everyone || !tips.testers.includes(address.toLowerCase())) return tips.everyone;
    const user = await signedInUser();
    return !!user && (await tipsOn(db, user));
  } catch {
    return false;
  }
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
    if (!mayRead()) return Response.json({ error: "try again" }, { status: 503, headers: { "retry-after": "5", "cache-control": "no-store" } });
    pending = read(address).finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
  }
  try {
    const [balances, offered, tipping] = await Promise.all([pending, network === "mainnet" ? relayOffered(address) : RELAY_OFF, tipsOffered(address)]);
    // Balances move with every stake and payout — never cached.
    return Response.json({ ...balances, network, otherNetworks: offered.deposits, withdrawNetworks: offered.withdrawals, tips: tipping }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "balance unavailable" }, { status: 502 });
  }
}
