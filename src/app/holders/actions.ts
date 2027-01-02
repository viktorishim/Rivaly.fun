"use server";

import { updateTag } from "next/cache";
import { headers } from "next/headers";
import { finishCheck, forgetWallet, heldBy, holderCheckOn, readHolding, startCheck, takeCoinOff, tokenReader, wearCoin, type Holding, type Outcome } from "@/lib/holders/check";
import { allowance } from "@/lib/allowance";
import { WEARERS_TAG } from "@/lib/holders/wearers";
import { SITE_URL } from "@/lib/site";
import { createAdminClient } from "@/lib/supabase/admin";
import { viewerId } from "@/lib/supabase/viewer";

// The $RIVALY holder check. Who is asking always comes from their session.

const NOT_OPEN = { ok: false, error: "The holder check isn’t open yet." } as const;
const TOO_MANY = { ok: false, error: "That’s a lot of tries. Wait a minute and try again." } as const;

const tries = new Map<string, () => boolean>();
function mayTry(userId: string): boolean {
  if (tries.size > 5000) tries.clear();
  let may = tries.get(userId);
  if (!may) tries.set(userId, (may = allowance(20, 60_000)));
  return may();
}

async function asked<T>(run: (db: ReturnType<typeof createAdminClient>, userId: string) => Promise<Outcome<T>>): Promise<Outcome<T>> {
  const userId = await viewerId();
  if (!userId) return { ok: false, error: "Sign in to check." };
  if (!mayTry(userId)) return TOO_MANY;
  const db = createAdminClient();
  if (!(await holderCheckOn(db, userId))) return NOT_OPEN;
  return run(db, userId);
}

export async function checkHolding(): Promise<Outcome<Holding>> {
  return asked((db, userId) => readHolding(db, tokenReader(), userId));
}

export async function askWallet(address: string): Promise<Outcome<{ message: string; held: number | null }>> {
  // Wallets compare this with the page they're on, so a local copy names itself.
  const origin = process.env.NODE_ENV === "development" ? `http://${(await headers()).get("host")}` : SITE_URL;
  return asked(async (db, userId) => {
    const started = await startCheck(db, userId, address, origin);
    return started.ok ? { ...started, held: await heldBy(tokenReader(), address).catch(() => null) } : started;
  });
}

export async function proveWallet(signature: string): Promise<Outcome<Holding>> {
  return asked(async (db, userId) => {
    const linked = await finishCheck(db, tokenReader(), userId, signature);
    return linked.ok ? readHolding(db, tokenReader(), userId) : linked;
  });
}

export async function removeWallet(): Promise<Outcome<Holding>> {
  return asked(async (db, userId) => {
    const gone = await forgetWallet(db, userId);
    if (!gone.ok) return gone;
    const left = await readHolding(db, tokenReader(), userId);
    // The coin goes with the wallet that earned it.
    if (left.ok && !left.holder && (await takeCoinOff(db, userId)).ok) updateTag(WEARERS_TAG);
    return left;
  });
}

/** Wear the coin beside your name, or take it off. */
export async function showCoin(on: boolean): Promise<Outcome<object>> {
  return asked(async (db, userId) => {
    const done = on === true ? await wearCoin(db, tokenReader(), userId) : await takeCoinOff(db, userId);
    if (done.ok) updateTag(WEARERS_TAG);
    return done;
  });
}
