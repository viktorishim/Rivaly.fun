import { ImageResponse } from "next/og";
import { headers } from "next/headers";
import { SIZE, shareFonts } from "@/components/share/kit-card-image";
import { personPicture } from "@/components/share/person-card-image";
import { siteUrl } from "@/lib/site";
import { getPlayerCard } from "@/lib/supabase/player-card";

// What a shared profile link unfurls as (WhatsApp, X, iMessage): their name
// and record beside their Rivaly card.
export const size = SIZE;
export const contentType = "image/jpeg";
export const alt = "A Rivaly card";

export default async function Image({ params }: { params: Promise<{ username: string }> }) {
  const { username } = await params;
  const [card, fonts] = await Promise.all([getPlayerCard(username), shareFonts()]);
  if (!card) return Response.redirect(siteUrl("/share/home.png"));
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
  let shield: string | null = null;
  try {
    const res = await fetch(`${origin}/profile/${encodeURIComponent(username)}/card`);
    if (res.ok) shield = `data:image/png;base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
  } catch {
    shield = null;
  }
  // The card's artwork makes a heavy PNG, and some chat apps skip heavy previews.
  const png = await new ImageResponse(personPicture(card, shield), { ...size, fonts }).arrayBuffer();
  const sharp = (await import("sharp")).default;
  const jpeg = await sharp(Buffer.from(png)).jpeg({ quality: 90, chromaSubsampling: "4:4:4" }).toBuffer();
  return new Response(new Uint8Array(jpeg), { headers: { "Content-Type": contentType, "Cache-Control": "public, max-age=0, must-revalidate" } });
}
