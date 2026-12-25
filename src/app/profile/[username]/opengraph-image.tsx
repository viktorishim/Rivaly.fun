import { ImageResponse } from "next/og";
import { SIZE, shareFonts } from "@/components/share/kit-card-image";
import { personPicture } from "@/components/share/person-card-image";
import { cardVersion } from "@/lib/card-version";
import { drawnOnce, showPicture } from "@/lib/drawn";
import { drawPlayerCard } from "@/lib/player-card-picture";
import { siteUrl } from "@/lib/site";
import { getPlayerCard } from "@/lib/supabase/player-card";

// What a shared profile link unfurls as (WhatsApp, X, iMessage): their name
// and record beside their Rivaly card.
export const size = SIZE;
export const contentType = "image/jpeg";
export const alt = "A Rivaly card";

const drawn = drawnOnce({ keepMs: 60_000 });

export default async function Image({ params }: { params: Promise<{ username: string }> }) {
  const { username } = await params;
  const card = await getPlayerCard(username).catch(() => null);
  if (!card) return Response.redirect(siteUrl("/share/home.png"));
  const outcome = await drawn(`${card.username}:${cardVersion(card.name, card.avatarUrl, card)}`, async () => async () => {
    const [fonts, shield] = await Promise.all([
      shareFonts(),
      drawPlayerCard(card, "png")
        .then(({ file }) => `data:image/png;base64,${file.toString("base64")}`)
        .catch(() => null),
    ]);
    // The card's artwork makes a heavy PNG, and some chat apps skip heavy previews.
    const png = await new ImageResponse(personPicture(card, shield), { ...size, fonts }).arrayBuffer();
    const sharp = (await import("sharp")).default;
    const jpeg = await sharp(Buffer.from(png)).jpeg({ quality: 90, chromaSubsampling: "4:4:4" }).toBuffer();
    return { body: new Uint8Array(jpeg), type: contentType, cache: "public, max-age=0, s-maxage=60" };
  });
  return typeof outcome === "string" ? Response.redirect(siteUrl("/share/home.png")) : showPicture(outcome);
}
