import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ReactNode } from "react";
import { lockupSvg, svgDataUri } from "@/lib/brand";
import { getCrestMap } from "@/lib/crests/map";
import { crestKey } from "@/lib/crests/key";
import { characterDataUrl } from "@/lib/rival-character-art";
import { teamIdentity } from "@/lib/team-identity";

// What every shared-link picture is made of: a white header, two bright
// colours meeting on a slant, and the app's display face. Drawn by next/og
// (Satori): flexbox only, every multi-child box says display:flex, and images
// go in as data URIs.

export const SIZE = { width: 1200, height: 630 };
export const PAINT = {
  yes: "#2f5fff",
  no: "#f0383b",
  yesFaded: "#a9b7dd",
  noFaded: "#e2b4b5",
  green: "#1fae63",
  sky: "#58a9f5",
  ink: "#0b1230",
  muted: "#56607e",
  white: "#ffffff",
};
export const HEADER_H = 236;
export const FACE = "Cabinet Grotesk";

let fonts: Promise<{ name: string; data: Buffer; weight: 500 | 700; style: "normal" }[]> | null = null;
/** The display face, from the app's own files, so no picture waits on another site. */
export function shareFonts() {
  fonts ??= Promise.all([
    readFile(join(process.cwd(), "src/fonts/cabinet-grotesk/CabinetGrotesk-Medium.woff")),
    readFile(join(process.cwd(), "src/fonts/cabinet-grotesk/CabinetGrotesk-Bold.woff")),
  ]).then(([medium, bold]) => [
    { name: FACE, data: medium, weight: 500 as const, style: "normal" as const },
    { name: FACE, data: bold, weight: 700 as const, style: "normal" as const },
  ]);
  fonts.catch(() => (fonts = null));
  return fonts;
}

/** Any picture as a PNG data URI (the renderer can't read WebP), or null if it can't be fetched in time. */
export async function pngFrom(url: string, px: number): Promise<string | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000), next: { revalidate: 86_400 } });
    if (!res.ok) return null;
    const sharp = (await import("sharp")).default;
    const png = await sharp(Buffer.from(await res.arrayBuffer())).resize(px, px, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
    return `data:image/png;base64,${png.toString("base64")}`;
  } catch {
    return null;
  }
}

/** A team's badge, or null when we don't have one. */
export async function crestFor(team: string, px = 256): Promise<string | null> {
  const map = await getCrestMap();
  const path = map.team[crestKey(team)];
  return path && map.base ? pngFrom(map.base + path, px) : null;
}

/** Someone's photo, or the character drawn from their name when they have none. */
export async function faceFor(person: { name: string; avatarUrl: string | null }, px: number): Promise<string> {
  const url = person.avatarUrl;
  const photo = url?.includes("/upload/") ? await pngFrom(url.replace("/upload/", `/upload/w_${px},h_${px},c_fill,g_face,f_png/`), px) : null;
  return photo ?? characterDataUrl(person.name, px);
}

export function Pic({ src, w, h = w, style }: { src: string; w: number; h?: number; style?: Record<string, string | number> }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} width={w} height={h} alt="" style={{ width: w, height: h, ...style }} />;
}

export function Logo({ color = PAINT.ink, height = 37 }: { color?: string; height?: number }) {
  return <Pic src={svgDataUri(lockupSvg({ word: color, spot: color, left: color, right: color }))} w={Math.round(height * 3.778)} h={height} />;
}

export function Crest({ team, src, size = 128 }: { team: string; src: string | null; size?: number }) {
  if (src) return <Pic src={src} w={size} style={{ objectFit: "contain" }} />;
  const id = teamIdentity(team);
  return (
    <div style={{ display: "flex", width: size, height: size, borderRadius: size, background: id.primary, color: id.ink, alignItems: "center", justifyContent: "center", fontSize: size * 0.32, fontWeight: 700 }}>
      {id.code}
    </div>
  );
}

/** Two colours meeting on a slant. `at` is where they meet, in percent of the width. */
export function Seam({ left, right, at = 50, width = SIZE.width, height }: { left: string; right: string; at?: number; width?: number; height: number }) {
  const x = (pct: number) => (pct / 100) * width;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect width="${width}" height="${height}" fill="${right}"/><path d="M0 0H${x(at + 6)}L${x(at - 6)} ${height}H0Z" fill="${left}"/></svg>`;
  return <Pic src={svgDataUri(svg)} w={width} h={height} style={{ position: "absolute", left: 0, top: 0 }} />;
}

/** The whole picture: header on white, the rest on colour. */
export function Frame({ header, children }: { header: ReactNode; children: ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", ...SIZE, background: PAINT.white, color: PAINT.ink, fontFamily: FACE, fontWeight: 700, letterSpacing: "-0.02em" }}>
      <div style={{ display: "flex", alignItems: "center", width: SIZE.width, height: HEADER_H, padding: "0 48px" }}>{header}</div>
      <div style={{ display: "flex", position: "relative", width: SIZE.width, height: SIZE.height - HEADER_H }}>{children}</div>
    </div>
  );
}

/** The largest size, up to `max`, at which `text` fits `width` on `lines` lines. */
export function fitSize(text: string, width: number, max: number, lines = 1): number {
  const perLine = Math.max(text.length / lines + (lines > 1 ? 4 : 0), 1);
  return Math.min(max, Math.floor(width / (perLine * 0.5)));
}

/** A drawn picture sent as a JPEG: well under half the PNG's weight, and every chat app takes it. */
export async function asJpeg(picture: Response, cacheControl: string): Promise<Response> {
  const sharp = (await import("sharp")).default;
  const jpeg = await sharp(Buffer.from(await picture.arrayBuffer())).jpeg({ quality: 82, mozjpeg: true }).toBuffer();
  return new Response(new Uint8Array(jpeg), { headers: { "Content-Type": "image/jpeg", "Cache-Control": cacheControl } });
}
