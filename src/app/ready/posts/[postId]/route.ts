import { sharedPostPreview } from "@/lib/arena/post-preview";
import { oneId } from "@/lib/public-reads/keys";
import { busyPage, readyPage } from "@/lib/ready-page";
import { isKnown } from "@/lib/supabase/known";

/** An address no post has: every address without a post shares its page. */
const NO_POST = "00000000-0000-4000-8000-000000000000";

// A single post, as every signed-out visitor sees it (lib/ready-page.ts).
export async function GET(request: Request, { params }: { params: Promise<{ postId: string }> }) {
  const postId = oneId((await params).postId);
  if (!postId) return new Response("Not found", { status: 404 });
  if (!(await isKnown("post", postId))) {
    let post;
    try {
      post = await sharedPostPreview(postId);
    } catch {
      return busyPage();
    }
    if (!post) return readyPage(request, `/arena/p/${NO_POST}`, (html) => html.replaceAll(NO_POST, postId));
  }
  return readyPage(request, `/arena/p/${postId}`);
}
