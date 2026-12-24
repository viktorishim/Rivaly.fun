"use client";

import { useParams } from "next/navigation";
import { cachedPost } from "@/lib/arena/feed-cache";
import type { PostItem } from "@/lib/arena/model";
import { PostShape } from "@/components/loading-shapes";
import { ArenaPost } from "./arena-post";

// Opened from the feed: the post you tapped is already here, so it's shown at
// once and its replies arrive under it.
export function ArenaPostWaiting() {
  const { postId } = useParams<{ postId: string }>();
  const post = cachedPost(postId) as PostItem | null;
  if (post) return <ArenaPost postId={postId} initial={{ post, replies: null }} waiting />;
  return (
    <div className="-mx-4 mt-10 md:mx-0" aria-busy>
      <PostShape />
    </div>
  );
}
