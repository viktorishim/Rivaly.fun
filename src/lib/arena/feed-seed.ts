// Server-only. The Arena's first page, put in the page itself when it's opened
// from a link or a reload, so the posts are there before the app has loaded.

import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { newRankedSession, type RankedSession } from "./data";
import { FEED_PAGE } from "./feed-rules";
import { toItems, type ArenaItem, type FeedRow } from "./model";

export interface FeedSeed {
  viewerId: string;
  items: ArenaItem[];
  session: RankedSession;
}

/** The page is shown without it after this long, and the browser asks instead. */
const WAIT_MS = 2_000;

/** Null when moving around inside the app (the browser already has a feed) or when it can't be read in time. */
export async function getFeedSeed(viewerId: string): Promise<FeedSeed | null> {
  if ((await headers()).get("sec-fetch-dest") !== "document") return null;
  const session = newRankedSession();
  try {
    const supabase = await createClient();
    const read = supabase.rpc("arena_ranked", { p_as_of: session.asOf, p_seed: session.seed, p_offset: 0, p_limit: FEED_PAGE });
    const res = await Promise.race([read, new Promise<null>((done) => setTimeout(() => done(null), WAIT_MS))]);
    if (!res || res.error) return null;
    return { viewerId, session, items: toItems((res.data ?? []) as FeedRow[]) };
  } catch {
    return null;
  }
}
