"use client";

import { createClient } from "@/lib/supabase/client";
import { READS, type ReadName, type ReadResult } from "./reads";

const TIMEOUT_MS = 10_000;

/** Whether this browser has a session. A local read unless the session is due a refresh. */
export async function hasSession(): Promise<boolean> {
  const { data } = await createClient().auth.getSession();
  return data.session !== null;
}

/** Public data for a screen: live for someone signed in, the shared copy for everyone else. Throws if it can't be read. */
export async function readPublic<N extends ReadName>(name: N, raw: string): Promise<ReadResult<N>> {
  const key = READS[name].key(raw);
  if (key === null) throw new Error(`can't read ${name} for that`);
  if (await hasSession()) return (await READS[name].load(createClient(), key)) as ReadResult<N>;
  const res = await fetch(`/api/public/${name}?k=${encodeURIComponent(key)}`, { credentials: "omit", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${name}: ${res.status}`);
  return (await res.json()) as ReadResult<N>;
}
