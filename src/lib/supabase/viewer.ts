import { cache } from "react";
import { createClient } from "@/lib/supabase/server";

const session = cache(async function session(): Promise<{ id: string | null; unchecked: boolean }> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  // A refused session is an answer; no answer at all (a dropped connection, a server error) isn't.
  const unchecked = !data.user && !!error && error.name !== "AuthSessionMissingError" && !(error.status && error.status >= 400 && error.status < 500);
  return { id: data.user?.id ?? null, unchecked };
});

/** Someone with a session that couldn't be checked just now, so "you can't see this" would be a guess. */
export async function viewerUnchecked(): Promise<boolean> {
  return (await session()).unchecked;
}

/**
 * Who is asking, checked with the auth server once per request. Null when
 * signed out, which needs no call at all. People with an account read live
 * data; everyone else shares a copy (public-read.ts).
 */
export async function viewerId(): Promise<string | null> {
  return (await session()).id;
}
