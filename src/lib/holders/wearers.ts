import { unstable_cache } from "next/cache";
import { sharedRead } from "@/lib/shared-read";
import { createAdminClient } from "@/lib/supabase/admin";

// Who wears the coin, and whether the holders page is open, handed to every page
// by the root layout. Only ids and usernames leave the server: never a wallet or an amount.

export const WEARERS_TAG = "wearers";

interface Wearing {
  on: boolean;
  who: string[];
  /** While the check is being tried out, only these accounts see coins and the page. Null: everyone does. */
  only: string[] | null;
}
const NOBODY: Wearing = { on: false, who: [], only: null };

const load = unstable_cache(
  async (): Promise<Wearing> => {
    const db = createAdminClient({ quick: true });
    const flags = await db.from("feature_flags").select("key, enabled").in("key", ["holder_check", "holder_check_admins"]);
    if (flags.error) throw new Error(flags.error.message);
    const on = (key: string) => flags.data.some((f) => f.key === key && f.enabled === true);
    if (!on("holder_check") && !on("holder_check_admins")) return NOBODY;
    const [badges, admins] = await Promise.all([
      db.from("holder_badges").select("user_id, profile:profiles(username)").order("since").limit(1000),
      on("holder_check") ? null : db.from("admins").select("user_id"),
    ]);
    if (badges.error) throw new Error(badges.error.message);
    if (admins?.error) throw new Error(admins.error.message);
    const rows = badges.data as unknown as { user_id: string; profile: { username: string } | null }[];
    return {
      on: true,
      who: rows.flatMap((b) => (b.profile ? [b.user_id, b.profile.username] : [b.user_id])),
      only: admins ? admins.data.map((a) => a.user_id as string) : null,
    };
  },
  ["coin-wearers-v2"],
  { revalidate: 60, tags: [WEARERS_TAG] },
);

const read = sharedRead(load, { freshMs: 5_000, retryMs: 15_000 });

export async function getWearers(viewerId: string | null): Promise<{ who: string[]; open: boolean }> {
  try {
    const { on, who, only } = await read();
    const open = on && (!only || (!!viewerId && only.includes(viewerId)));
    return { who: open ? who : [], open };
  } catch {
    return { who: [], open: false }; // a missing coin never breaks a page
  }
}
