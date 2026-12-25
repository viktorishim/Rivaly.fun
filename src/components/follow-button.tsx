"use client";

import { useState, useTransition } from "react";
import { toggleFollow } from "@/app/profile/actions";
import { useCurrentUser } from "./current-user-provider";
import { openAuthModal } from "@/lib/auth-modal-store";
import { Button } from "./ui/button";

// Real ids are UUIDs; mock profile ids are short "u1"-style strings —
// following a mock profile can't be persisted (the follows table's FK
// requires both sides to be real profiles rows), so that case keeps the
// original local-only toggle. Following a real profile calls the real
// action; the RLS-enforced follows table is the source of truth, with
// initialFollowing (server-fetched) as the starting point so a page load
// already shows the correct state instead of always starting at "Follow".
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function FollowButton({
  profileId,
  initialFollowing = false,
  variant = "default",
}: {
  profileId: string;
  initialFollowing?: boolean;
  /** "secondary": beside Challenge on a profile, which is the main action there. "compact": full-width and small (Arena's Rivals row). */
  variant?: "default" | "secondary" | "compact";
}) {
  const currentUser = useCurrentUser();
  const isRealTarget = UUID_RE.test(profileId);
  const [following, setFollowing] = useState(initialFollowing);
  const [pending, startTransition] = useTransition();

  function handleClick() {
    if (!isRealTarget) {
      setFollowing((f) => !f);
      return;
    }
    if (!currentUser) {
      openAuthModal({ next: window.location.pathname });
      return;
    }
    const next = !following;
    setFollowing(next); // optimistic — reverted below if the action fails
    startTransition(async () => {
      const res = await toggleFollow(profileId, following);
      if (!res.ok) setFollowing(!next);
    });
  }

  if (variant === "secondary") {
    return (
      <Button variant="secondary" onClick={handleClick} disabled={pending} aria-pressed={following}>
        {following ? "Following" : "Follow"}
      </Button>
    );
  }

  return (
    <button
      onClick={handleClick}
      disabled={pending}
      className={`rounded-control font-semibold transition-transform duration-100 ease-out active:scale-[0.97] disabled:opacity-70 ${variant === "compact" ? "h-8 w-full text-caption" : "h-9 px-4 text-label"} ${
        following ? "text-foreground edge-strong" : variant === "compact" ? "bg-yes-tint text-yes-ink hover:bg-yes-tint-strong" : "bg-yes text-white"
      }`}
    >
      {following ? "Following" : "Follow"}
    </button>
  );
}
