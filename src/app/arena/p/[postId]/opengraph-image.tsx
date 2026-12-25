import { ImageResponse } from "next/og";
import { SIZE, faceFor, shareFonts } from "@/components/share/kit-card-image";
import { pagePicture } from "@/components/share/page-card-image";
import { postPicture } from "@/components/share/post-card-image";
import { sharedPostPreview } from "@/lib/arena/post-preview";

// The picture a shared take unfurls as in WhatsApp, X, iMessage: who said it,
// what they said, and for a call, the side they took and how it went.
export const size = SIZE;
export const contentType = "image/png";
export const alt = "A take on Rivaly";

export default async function Image({ params }: { params: Promise<{ postId: string }> }) {
  const { postId } = await params;
  const post = /^[0-9a-f-]{36}$/i.test(postId) ? await sharedPostPreview(postId.toLowerCase()).catch(() => null) : null;
  const fonts = await shareFonts();
  if (!post) return new ImageResponse(await pagePicture("arena"), { ...size, fonts });
  const face = await faceFor({ name: post.author?.username ?? "Rivaly", avatarUrl: post.author?.avatar_url ?? null }, 168);
  return new ImageResponse(postPicture(post, face), { ...size, fonts });
}
