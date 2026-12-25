import { publicRead } from "@/lib/supabase/public-read";
import type { CardPost } from "@/components/share/post-card-image";

/** What a shared link says about a post: the same for everyone, so one copy serves all of them. */
export const sharedPostPreview = publicRead<CardPost>(
  "post-preview",
  async (db, postId) => {
    const { data, error } = await db
      .from("posts")
      .select("body, side, author:profiles!posts_author_id_fkey(display_name, username, avatar_url), room:rooms(prediction, status, resolved_outcome)")
      .eq("id", postId)
      .maybeSingle();
    if (error && error.code !== "22P02") throw new Error(error.message);
    return data as unknown as CardPost | null;
  },
  { of: "post", maxAgeMs: 15_000 },
);
