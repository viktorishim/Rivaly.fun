import { ImageResponse } from "next/og";
import { SIZE, shareFonts } from "@/components/share/kit-card-image";
import { PAGES, pagePicture, type PageName } from "@/components/share/page-card-image";

// The link pictures for pages without one of their own, drawn once at build:
// /share/home.png, /share/docs.png and so on.
export const dynamic = "force-static";
export const dynamicParams = false;
export const generateStaticParams = () => Object.keys(PAGES).map((name) => ({ page: `${name}.png` }));

export async function GET(_req: Request, { params }: { params: Promise<{ page: string }> }) {
  const name = (await params).page.replace(/\.png$/, "");
  if (!(name in PAGES)) return new Response("Not found", { status: 404 });
  return new ImageResponse(await pagePicture(name as PageName), { ...SIZE, fonts: await shareFonts() });
}
