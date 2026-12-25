import { ImageResponse } from "next/og";
import { SIZE, faceFor, shareFonts } from "@/components/share/kit-card-image";
import { postPicture } from "@/components/share/post-card-image";
import { drawnOnce, pictureOf, showPicture } from "@/lib/drawn";
import { siteUrl } from "@/lib/site";
import { sharedPostPreview } from "@/lib/arena/post-preview";

// The picture a shared take unfurls as in WhatsApp, X, iMessage: who said it,
// what they said, and for a call, the side they took and how it went.
export const size = SIZE;
export const contentType = "image/png";
export const alt = "A take on Rivaly";

const drawn = drawnOnce({ keepMs: 60_000 });

export default async function Image({ params }: { params: Promise<{ postId: string }> }) {
  const postId = (await params).postId.toLowerCase();
  const outcome = await drawn(postId, async () => {
    const post = /^[0-9a-f-]{36}$/.test(postId) ? await sharedPostPreview(postId).catch(() => null) : null;
    if (!post) return null;
    return async () => {
      const [fonts, face] = await Promise.all([shareFonts(), faceFor({ name: post.author?.username ?? "Rivaly", avatarUrl: post.author?.avatar_url ?? null }, 168)]);
      return pictureOf(new ImageResponse(postPicture(post, face), { ...size, fonts }), contentType, "public, max-age=0, s-maxage=60");
    };
  }).catch(() => "busy" as const);
  return typeof outcome === "string" ? Response.redirect(siteUrl("/share/arena.png")) : showPicture(outcome);
}
