import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { CARD_H, CARD_W, playerCard, type PlayerCardData, type Tier } from "@/components/profile/player-card-image";
import { pngFrom } from "@/components/share/kit-card-image";
import { cloudinaryAvatarUrl } from "@/lib/cloudinary";
import { cardFonts } from "@/lib/og-fonts";
import { characterDataUrl } from "@/lib/rival-character-art";

const ART: Record<Tier, () => Promise<Buffer>> = {
  gold: () => readFile(join(process.cwd(), "public/card-gold.png")),
  silver: () => readFile(join(process.cwd(), "public/card-silver.png")),
  bronze: () => readFile(join(process.cwd(), "public/card-bronze.png")),
};

/** The Rivaly card (portrait, transparent around the shield). `whole` is false when a photo or font was missing, so it is worth drawing again soon. */
export async function drawPlayerCard(card: PlayerCardData, as: "webp" | "png"): Promise<{ file: Buffer; whole: boolean }> {
  const [art, fonts, photo] = await Promise.all([ART[card.tier ?? "bronze"](), cardFonts(), card.avatarUrl ? pngFrom(cloudinaryAvatarUrl(card.avatarUrl, 190), 380) : null]);
  // The drawn character goes in as a plain SVG image (Satori can't render React components).
  const character = characterDataUrl(card.name, 360);
  const front = await new ImageResponse(playerCard({ ...card, avatarUrl: photo }, character), { width: CARD_W, height: CARD_H, fonts }).arrayBuffer();
  // Laying the shield behind it here is much quicker than drawing it with the rest.
  const sharp = (await import("sharp")).default;
  const picture = sharp(art).resize(CARD_W, CARD_H, { fit: "fill" }).composite([{ input: Buffer.from(front) }]);
  const file = await (as === "webp" ? picture.webp({ quality: 90 }) : picture.png({ compressionLevel: 6 })).toBuffer();
  return { file, whole: fonts.length > 0 && (photo !== null || !card.avatarUrl) };
}
