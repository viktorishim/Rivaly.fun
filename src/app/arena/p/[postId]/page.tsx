import type { Metadata } from "next";
import { pageMeta } from "@/lib/seo";
import { createClient } from "@/lib/supabase/server";
import { publicRead } from "@/lib/supabase/public-read";
import { sharedPostPreview } from "@/lib/arena/post-preview";
import { getCurrentProfile } from "@/lib/supabase/current-user";
import { readPost as readOnePost, readThread } from "@/lib/arena/read-posts";
import type { PostItem } from "@/lib/arena/model";
import { ArenaPost } from "@/components/arena/arena-post";

// A post's own page — what a shared receipt or take links to.
export async function generateMetadata({ params }: { params: Promise<{ postId: string }> }): Promise<Metadata> {
  const { postId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(postId)) return { title: "Post not found", robots: { index: false } };
  const row = await sharedPostPreview(postId.toLowerCase()).catch(() => null);
  if (!row) return { title: "Post not found", robots: { index: false } };
  const who = row.author?.display_name ?? "A rival";
  return pageMeta({
    title: `${who} on Rivaly`,
    description: row.body.slice(0, 160) || `${who} made a call on Rivaly.`,
    path: `/arena/p/${postId}`,
    picture: "own",
    absoluteTitle: true,
  });
}

/** What a signed-out visitor sees, shared by all of them. */
const sharedThread = publicRead<{ post: PostItem | null; replies: PostItem[] | null }>("arena-thread", async (db, postId) => {
  const [post, replies] = await Promise.all([readOnePost(db, postId, null), readThread(db, postId, null)]);
  return { post, replies };
}, { of: "post" });

/** The post and its replies, so they're in the page before the app loads. Null when they can't be read: the browser asks instead. */
async function readPost(postId: string): Promise<{ post: PostItem | null; replies: PostItem[] | null } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(postId)) return { post: null, replies: [] };
  try {
    const [me, supabase] = await Promise.all([getCurrentProfile(), createClient()]);
    if (!me) return await sharedThread(postId.toLowerCase());
    const [post, replies] = await Promise.all([
      readOnePost(supabase, postId, me.id),
      readThread(supabase, postId, me.id).catch(() => null),
    ]);
    return { post, replies };
  } catch {
    return null;
  }
}

export default async function ArenaPostPage({ params }: { params: Promise<{ postId: string }> }) {
  const { postId } = await params;
  return (
    <main className="mx-auto min-w-0 max-w-2xl px-4 py-6 md:px-6 md:py-12">
      <ArenaPost postId={postId} initial={await readPost(postId)} />
    </main>
  );
}
