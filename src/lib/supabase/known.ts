import { unstable_cache } from "next/cache";
import { sharedRead } from "@/lib/shared-read";
import { sharedTurns } from "@/lib/turns";
import { publicClient } from "./public";

// Which public things exist, so asking for one that doesn't costs almost
// nothing. The lists are one shared copy, read at most once a minute. Something
// newer than the copy, or a combination nobody has asked for lately, takes one
// of a limited number of turns instead (lib/turns.ts).

export type Kind = "room" | "match" | "profile" | "username" | "post";

const RECENT = 1000;
const NEAR_PAST_MS = 3 * 86_400_000;
const NEAR_FUTURE_MS = 22 * 86_400_000;

type Answer<T> = { data: T[] | null; error: { message: string } | null };
const rows = <T>({ data, error }: Answer<T>): T[] => {
  if (error) throw new Error(error.message);
  return data ?? [];
};

const load = unstable_cache(
  async (): Promise<Record<Kind, string[]>> => {
    const db = publicClient();
    if (!db) throw new Error("no database configured");
    const now = Date.now();
    const at = (ms: number) => new Date(now + ms).toISOString();
    const [rooms, profiles, posts, matches] = await Promise.all([
      db.from("rooms").select("id, match_id").eq("visibility", "public").order("created_at", { ascending: false }).limit(RECENT).then((r) => rows<{ id: string; match_id: string }>(r)),
      db.from("profiles").select("id, username").order("created_at", { ascending: false }).limit(RECENT).then((r) => rows<{ id: string; username: string | null }>(r)),
      db.from("posts").select("id").order("created_at", { ascending: false }).limit(RECENT).then((r) => rows<{ id: string }>(r)),
      db.from("matches").select("id").gte("kickoff_at", at(-NEAR_PAST_MS)).lte("kickoff_at", at(NEAR_FUTURE_MS)).limit(RECENT).then((r) => rows<{ id: string }>(r)),
    ]);
    return {
      room: rooms.map((r) => r.id),
      match: [...new Set([...rooms.map((r) => r.match_id), ...matches.map((m) => m.id)])],
      profile: profiles.map((p) => p.id),
      username: profiles.flatMap((p) => (p.username ? [p.username] : [])),
      post: posts.map((p) => p.id),
    };
  },
  ["known-public-v1"],
  { revalidate: 60 },
);

const lists = sharedRead(
  async () => {
    const all = await load();
    return new Map((Object.keys(all) as Kind[]).map((kind) => [kind, new Set(all[kind])]));
  },
  { freshMs: 30_000, retryMs: 5_000 },
);

/** Whether the shared list has it. Something made in the last minute may not be on it yet. */
export async function isKnown(kind: Kind, key: string): Promise<boolean> {
  try {
    return (await lists()).get(kind)?.has(key) ?? false;
  } catch {
    return false;
  }
}

const TURNS = { places: 60, slotMs: 10_000, here: 20 };

/** Whether this may be read now: always for something we know of, a limited number of times for anything else. */
export function mayRead(name: string, kind: Kind | null): (key: string) => Promise<boolean> {
  const turn = sharedTurns((place, slot, key) => unstable_cache(async () => key, ["read-turn", name, String(place), String(slot)], { revalidate: 60 })(), TURNS);
  return async (key) => (kind !== null && (await isKnown(kind, key))) || turn(key);
}
