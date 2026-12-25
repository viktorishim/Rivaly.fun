import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { getPlayerCard } from "@/lib/supabase/player-card";
import { CARD_H, CARD_W, playerCard, type Tier } from "@/components/profile/player-card-image";
import { pngFrom } from "@/components/share/kit-card-image";
import { cardVersion } from "@/lib/card-version";
import { cloudinaryAvatarUrl } from "@/lib/cloudinary";
import { cardFonts } from "@/lib/og-fonts";
import { characterDataUrl } from "@/lib/rival-character-art";

const ART: Record<Tier, () => Promise<Buffer>> = {
  gold: () => readFile(join(process.cwd(), "public/card-gold.png")),
  silver: () => readFile(join(process.cwd(), "public/card-silver.png")),
  bronze: () => readFile(join(process.cwd(), "public/card-bronze.png")),
};

// The Rivaly card as one picture (portrait, transparent around the shield).
// The profile's card sheet asks for WebP (`as=webp`), a ninth of the PNG's
// weight; the link preview is drawn from the PNG. `v` is cardVersion(): while
// it matches what the card shows, the picture can be kept.
export async function GET(req: Request, { params }: { params: Promise<{ username: string }> }) {
  const { username } = await params;
  const q = new URL(req.url).searchParams;
  const card = await getPlayerCard(username);
  if (!card) return new Response("Not found", { status: 404 });
  const [art, fonts, photo] = await Promise.all([ART[card.tier ?? "bronze"](), cardFonts(), card.avatarUrl ? pngFrom(cloudinaryAvatarUrl(card.avatarUrl, 190), 380) : null]);
  // The drawn character goes in as a plain SVG image (Satori can't render React components).
  const character = characterDataUrl(card.name, 360);
  const front = await new ImageResponse(playerCard({ ...card, avatarUrl: photo }, character), { width: CARD_W, height: CARD_H, fonts }).arrayBuffer();
  // Laying the shield behind it here is much quicker than drawing it with the rest.
  const sharp = (await import("sharp")).default;
  const picture = sharp(art).resize(CARD_W, CARD_H, { fit: "fill" }).composite([{ input: Buffer.from(front) }]);
  // A photo that couldn't be fetched, or a missing font, is tried again soon.
  const whole = fonts.length > 0 && (photo !== null || !card.avatarUrl);
  const keep = whole && q.get("v") === cardVersion(card.name, card.avatarUrl, card);
  const headers = { "Cache-Control": keep ? "public, max-age=3600, s-maxage=86400" : "public, max-age=60, s-maxage=60" };
  const webp = q.get("as") === "webp";
  const file = await (webp ? picture.webp({ quality: 90 }) : picture.png({ compressionLevel: 6 })).toBuffer();
  return new Response(new Uint8Array(file), { headers: { ...headers, "Content-Type": webp ? "image/webp" : "image/png" } });
}
