import { unstable_cache } from "next/cache";
import { publicClient } from "@/lib/supabase/public";
import { sharedRead } from "@/lib/shared-read";

// Which teams and leagues have a real badge, and where it lives. Read once
// per 10 minutes on the server (the table is public, so the anon key — no
// cookies, cacheable) and handed to CrestProvider by the root layout, so no
// crest ever costs a lookup of its own. File names only (~25 chars each):
// the bucket prefix is added on the client.

import { EMPTY_CRESTS, type CrestMap } from "./map-types";

export type { CrestMap };

const load = unstable_cache(
  async (): Promise<CrestMap> => {
    const db = publicClient();
    if (!db) return EMPTY_CRESTS;
    const { data, error } = await db.from("crests").select("kind, name_key, path").limit(5000);
    // Throwing keeps a failed or empty read out of the cache, so the badges
    // already on show stay there.
    if (error) throw new Error(error.message);
    if (!data?.length) throw new Error("no crests came back");
    const map: CrestMap = { base: `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/crests/`, team: {}, league: {} };
    for (const c of data) map[c.kind as "team" | "league"][c.name_key] = c.path;
    return map;
  },
  ["crest-map-v2"],
  { revalidate: 600, tags: ["crests"] },
);

const read = sharedRead(load, { freshMs: 60_000, retryMs: 10_000 });

export async function getCrestMap(): Promise<CrestMap> {
  try {
    return await read();
  } catch {
    return EMPTY_CRESTS; // never let crests break a page
  }
}
