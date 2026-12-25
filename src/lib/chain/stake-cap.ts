// Server-only. The most one person can stake in one go right now: the lower of
// the setting in Admin and the contract's own limit. The contract refuses
// anything over its limit, so screens show this number instead of letting
// someone find out after signing.

import { unstable_cache } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { rivalyRoomsAbi } from "./abi.ts";
import { chainConfig } from "./config.ts";
import { MAINNET_CAPS, syncNetwork } from "./network.ts";
import { chainReader } from "./server.ts";
import { lowestCap } from "../stake-limits.ts";
import { publicCopies, type Copy } from "../public-copy.ts";

const FRESH_MS = 5 * 60_000;
const READ_MS = 2_500;
let known: { rooms: string; cents: number; at: number } | null = null;

/** The contract's largest stake. If it can't be read, the last answer, or the opening limit on mainnet. */
export async function contractCapCents(): Promise<number | null> {
  const network = await syncNetwork();
  const cfg = chainConfig();
  if (!cfg) return null;
  const last = known?.rooms === cfg.rooms ? known : null;
  if (last && Date.now() - last.at < FRESH_MS) return last.cents;
  try {
    const caps = await Promise.race([
      chainReader().readContract({ address: cfg.rooms, abi: rivalyRoomsAbi, functionName: "caps" } as never) as Promise<readonly bigint[]>,
      new Promise<never>((_, no) => setTimeout(() => no(new Error("caps read timed out")), READ_MS)),
    ]);
    known = { rooms: cfg.rooms, cents: Number(caps[1]), at: Date.now() };
    return known.cents;
  } catch {
    return last?.cents ?? (network === "mainnet" ? MAINNET_CAPS.maxStakeCents : null);
  }
}

// Every server shares one copy, so a new server starting up asks the database nothing.
const read = async (): Promise<Copy<number | null>> => {
  const [contract, setting] = await Promise.all([contractCapCents(), settingCapCents()]);
  return { at: Date.now(), value: lowestCap(contract, setting) };
};
const shared = publicCopies<number | null>(
  { any: unstable_cache(read, ["stake-cap"], { revalidate: 40 }), slot: unstable_cache((_: string, slot: number) => (void slot, read()), ["stake-cap-slot"], { revalidate: 120 }) },
  { maxAgeMs: 60_000, localMs: 30_000, retryMs: 5_000 },
);

/** For screens. Never fails: with nothing to go on it says there's no limit to show, and the server still checks. */
export const stakeCapCents = (): Promise<number | null> => shared("all").catch(() => null);

async function settingCapCents(): Promise<number | null> {
  const { data, error } = await createAdminClient({ quick: true }).from("platform_settings").select("max_stake_cents").eq("id", true).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as { max_stake_cents?: number | null } | null)?.max_stake_cents ?? null;
}
