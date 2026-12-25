// Geist (the app's own interface face) for the Rivaly player card (next/og). Satori can't read the
// self-hosted woff2 files, so it takes TTF from Google Fonts, kept for a month
// between servers; if that fails the card still renders in the default face.
const KEPT = { next: { revalidate: 30 * 86_400 } };
let fonts: Promise<{ name: string; data: ArrayBuffer; weight: 500 | 800; style: "normal" }[]> | null = null;
export function cardFonts() {
  fonts ??= Promise.all(
    ([500, 800] as const).map(async (weight) => {
      const css = await (await fetch(`https://fonts.googleapis.com/css2?family=Geist:wght@${weight}`, KEPT)).text();
      const url = css.match(/src: url\((.+?)\) format\('(?:truetype|opentype)'\)/)?.[1];
      if (!url) throw new Error("no font");
      return { name: "Geist", data: await (await fetch(url, KEPT)).arrayBuffer(), weight, style: "normal" as const };
    }),
  ).catch(() => {
    fonts = null;
    return [];
  });
  return fonts;
}
