import { unstable_cache } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { publicCopies, type Copy } from "@/lib/public-copy";
import { mayRead, type Kind } from "@/lib/supabase/known";
import { publicClient } from "@/lib/supabase/public";

// Reads for signed-out visitors, shared by all of them. They go through the
// anon key with no cookies, so the database only ever returns what anyone may
// see: a private room, its people and its chat can't get into a shared copy.
// `load` must throw when it couldn't read; null means "it isn't there".
// `of` says what a key names, so made-up ones are caught before they are read:
// a kind of thing, "mixed" for a combination or a search, or "fixed" when only
// a few keys are possible.

export function publicRead<T>(name: string, load: (db: SupabaseClient, key: string) => Promise<T | null>, { of, maxAgeMs = 6_000 }: { of: Kind | "mixed" | "fixed"; maxAgeMs?: number }): (key: string) => Promise<T | null> {
  const read = async (key: string): Promise<Copy<T | null>> => {
    const db = publicClient();
    if (!db) return { at: Date.now(), value: null };
    const at = Date.now();
    return { at, value: (await load(db, key)) ?? null };
  };
  const any = unstable_cache(read, ["public-read", name], { revalidate: Math.max(2, Math.floor((maxAgeMs * 2) / 3 / 1000)) });
  const slot = unstable_cache((key: string, slot: number) => (void slot, read(key)), ["public-read-slot", name], { revalidate: 60 });
  return publicCopies<T | null>({ any, slot }, { maxAgeMs, localMs: 1_000, retryMs: 3_000 }, { may: of === "fixed" ? undefined : mayRead(name, of === "mixed" ? null : of) });
}
