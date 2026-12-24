"use client";

import { useSearchParams } from "next/navigation";
import { useCurrentUser } from "@/components/current-user-provider";
import { ArenaScreen } from "@/components/arena-screen";
import { cachedView } from "@/lib/arena/feed-cache";
import { viewKey } from "@/lib/arena/feed-rules";

// While the server answers: the feed you already have, working, instead of
// grey shapes. First time in, the shapes (`children`).
export function ArenaWaiting({ children }: { children: React.ReactNode }) {
  const me = useCurrentUser();
  const tab = useSearchParams().get("tab");
  const feed = !tab || tab === "feed";
  if (me && feed && cachedView(viewKey(me.id, "global", null))) return <ArenaScreen initialTab="feed" />;
  return children;
}
