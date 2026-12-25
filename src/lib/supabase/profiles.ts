import { cache } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { publicRead } from "@/lib/supabase/public-read";
import { viewerId } from "@/lib/supabase/viewer";
import { mapProfileRow, PROFILE_COLUMNS, type ProfileRow } from "@/lib/supabase/current-user";
import type { Profile } from "@/lib/types";

// Real ids are UUIDs; every mock profile id is a short "u1"-style string.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function readProfile(db: SupabaseClient, column: "id" | "username", value: string): Promise<Profile | null> {
  const { data, error } = await db.from("profiles").select(PROFILE_COLUMNS).eq(column, value).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? mapProfileRow(data as unknown as ProfileRow) : null;
}

const sharedByName = publicRead("profile-name", (db, name) => readProfile(db, "username", name), { of: "username" });
const sharedById = publicRead("profile-id", (db, id) => readProfile(db, "id", id), { of: "profile", maxAgeMs: 30_000 });

/** A real profile by username (no sample-data fallback). Live for people with an account; signed-out visitors share a copy. */
export const getProfileByUsername = cache(async function getProfileByUsername(username: string): Promise<Profile | undefined> {
  if (!username || username.length > 64) return undefined;
  if (!(await viewerId())) return (await sharedByName(username)) ?? undefined;
  return (await readProfile(await createClient(), "username", username).catch(() => null)) ?? undefined;
});

/** Same idea as getProfileByUsername, keyed by id — e.g. a room's creator_id. */
export async function getProfileById(id: string): Promise<Profile | undefined> {
  if (!UUID_RE.test(id)) return undefined;

  const read = (await viewerId()) ? readProfile(await createClient(), "id", id) : sharedById(id.toLowerCase());
  return (await read.catch(() => null)) ?? undefined;
}

/**
 * Does the signed-in user already follow this profile? Only meaningful
 * between two real accounts — a mock target id can't exist in the real
 * follows table at all (its FK requires both sides to be real profiles
 * rows), so this returns false for any mock id without needing a query.
 */
export async function currentUserFollows(targetUserId: string): Promise<boolean> {
  if (!UUID_RE.test(targetUserId)) return false;

  const me = await viewerId();
  if (!me) return false;
  const supabase = await createClient();

  const { data } = await supabase
    .from("follows")
    .select("follower_id")
    .eq("follower_id", me)
    .eq("following_id", targetUserId)
    .maybeSingle();

  return data !== null;
}
