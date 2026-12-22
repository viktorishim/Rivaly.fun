"use server";

// Test USDC faucet (testnet only — remove before mainnet). No sign-in: paste
// your Rivaly wallet address. The database decides (start_faucet_claim: the
// address must be a Rivaly account's Elysium wallet, cooldowns, a per-network
// limit, the daily cap) and lib/grants/faucet.ts sends.

import { moneyBlocked, syncNetwork } from "@/lib/chain/network";
import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { chainConfig } from "@/lib/chain/config";
import { evmAddress } from "@/lib/chain/stake-flow";
import { elysiumGrantsReady } from "@/lib/grants/signup-elysium";
import { sendFaucetClaim } from "@/lib/grants/faucet";
import { faucetState, type FaucetState } from "./state";

export type ClaimResult = { ok: true; cents: number; state: FaucetState } | { ok: false; error: string; state: FaucetState | null };

const REASONS: Record<string, string> = {
  faucet_off: "The faucet is closed right now.",
  unknown_wallet: "That isn't a Rivaly wallet yet. Sign up, then paste the address from your Wallet page.",
  restricted: "This account can't use the faucet.",
  cooldown: "This wallet has already topped up. Come back when the timer's done.",
  ip_limit: "That's the most top-ups for one network today. Try again tomorrow.",
  daily_cap: "The faucet's dry for today. Back tomorrow.",
};

/** The caller's network, hashed with a server secret: limits per network without keeping IPs. */
async function networkHash(): Promise<string> {
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? h.get("x-real-ip") ?? "unknown").split(",")[0].trim();
  const secret = process.env.ADMIN_SESSION_SECRET ?? process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  return createHash("sha256").update(`faucet:${ip}:${secret}`).digest("hex").slice(0, 32);
}

export async function claimFaucet(address: string): Promise<ClaimResult> {
  const wallet = evmAddress(String(address).trim());
  if (!wallet) return { ok: false, error: "That doesn't look like a wallet address (0x…).", state: null };
  const blocked = await moneyBlocked();
  if (blocked) return { ok: false, error: blocked, state: null };
  // Test money only: never on mainnet, whatever the settings say.
  if ((await syncNetwork()) !== "testnet") return { ok: false, error: "The faucet isn't running right now.", state: null };
  if (!chainConfig() || !elysiumGrantsReady()) return { ok: false, error: "The faucet isn't running right now.", state: null };

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("start_faucet_claim", { p_wallet: wallet, p_ip_hash: await networkHash() });
  const row = (data as { id: string; user_id: string; wallet: string; cents: number }[] | null)?.[0];
  if (error || !row) {
    const reason = Object.keys(REASONS).find((k) => error?.message.includes(k));
    return { ok: false, error: reason ? REASONS[reason] : "Couldn't top up — try again.", state: await faucetState(wallet) };
  }

  const cents = Number(row.cents);
  const result = await sendFaucetClaim(admin, { id: row.id, userId: row.user_id, wallet: row.wallet, cents });
  const state = await faucetState(wallet);
  if (result === "low_balance") return { ok: false, error: "The faucet's being refilled. Try again in a bit.", state };
  if (result === "failed") return { ok: false, error: "That top-up didn't go through — nothing was sent. Try again.", state };
  return { ok: true, cents, state };
}
