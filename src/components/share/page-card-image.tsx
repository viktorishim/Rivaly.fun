import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Frame, HEADER_H, Logo, PAINT, Pic, Seam, fitSize } from "./kit-card-image";

// The picture for a page that isn't a room, a person or a post: one line, the
// page's name set large, and an object from the landing page's world.

type Thing = "ball" | "ring" | "tickets" | "dial" | "mast";
interface Page {
  line: string;
  word: string;
  /** Where the page has two sides, the second word sits on the right. */
  other?: string;
  thing: Thing;
  colors: [string, string];
}

const { yes, no, green, sky } = PAINT;
export const PAGES = {
  home: { line: "What's everyone calling?", word: "Yes", other: "No", thing: "ball", colors: [yes, no] },
  rooms: { line: "Pick a side, take someone on", word: "Rooms", thing: "ball", colors: [yes, no] },
  room: { line: "Open it and pick a side", word: "Yes", other: "No", thing: "ball", colors: [yes, no] },
  arena: { line: "Takes, leagues, leaderboard", word: "Arena", thing: "ball", colors: [no, yes] },
  docs: { line: "How Rivaly works", word: "Pick a side", thing: "ring", colors: [yes, sky] },
  about: { line: "People play people", word: "About", thing: "ball", colors: [green, yes] },
  roadmap: { line: "What's done, what's next", word: "Roadmap", thing: "dial", colors: [yes, green] },
  support: { line: "Stuck? We'll help", word: "Support", thing: "ball", colors: [yes, green] },
  play: { line: "Responsible play", word: "Keep it fun", thing: "ball", colors: [green, sky] },
  terms: { line: "The rules, in plain English", word: "Terms", thing: "tickets", colors: [green, yes] },
  privacy: { line: "What we keep, and why", word: "Privacy", thing: "tickets", colors: [yes, sky] },
  search: { line: "Rooms, matches and rivals", word: "Search", thing: "ball", colors: [yes, green] },
  feedback: { line: "Tell us how it went", word: "Feedback", thing: "tickets", colors: [no, sky] },
  faucet: { line: "Free play money for testing", word: "Test USDC", thing: "dial", colors: [yes, sky] },
  holders: { line: "What $RIVALY holders get", word: "Holders", thing: "ring", colors: [yes, green] },
  mainnet: { line: "Real money is live", word: "Live", thing: "mast", colors: [green, yes] },
} satisfies Record<string, Page>;
export type PageName = keyof typeof PAGES;

// Where each object sits over the slant, once trimmed to its own edges.
const THINGS: Record<Thing, { w: number; h: number; left: number; top: number }> = {
  ball: { w: 330, h: 330, left: 790, top: 44 },
  ring: { w: 330, h: 380, left: 810, top: 24 },
  tickets: { w: 430, h: 300, left: 730, top: 60 },
  dial: { w: 390, h: 350, left: 760, top: 28 },
  mast: { w: 260, h: 394, left: 860, top: 0 },
};

const file = (thing: Thing): Promise<Buffer> => {
  const root = process.cwd();
  if (thing === "ring") return readFile(join(root, "public/landing/fees/ring_end.webp"));
  if (thing === "tickets") return readFile(join(root, "public/landing/fees/tix_end.webp"));
  if (thing === "dial") return readFile(join(root, "public/landing/fees/host_end.webp"));
  if (thing === "mast") return readFile(join(root, "public/landing/sky/mast_on.webp"));
  return readFile(join(root, "public/landing/ball_spin.webp"));
};

async function draw(thing: Thing): Promise<string> {
  const sharp = (await import("sharp")).default;
  const box = THINGS[thing];
  let img = sharp(await file(thing));
  // The ball's file is a sheet of 256px frames; the first shows both halves.
  if (thing === "ball") img = img.extract({ left: 0, top: 0, width: 256, height: 256 });
  const png = await img.resize(box.w, box.h, { fit: thing === "mast" ? "cover" : "contain", position: "top", background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}

export async function pagePicture(name: PageName) {
  const page: Page = PAGES[name];
  const src = await draw(page.thing);
  const split = page.other !== undefined;
  const box = split ? { ...THINGS.ball, left: 435, top: 32 } : THINGS[page.thing];
  const word = { display: "flex", position: "absolute", lineHeight: 1, letterSpacing: "-0.055em", color: PAINT.white } as const;
  const size = split ? 218 : fitSize(page.word, 600, 200);
  return (
    <Frame
      header={
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: 1104 }}>
          <div style={{ display: "flex", width: 800, fontSize: fitSize(page.line, 800, 84), lineHeight: 1, letterSpacing: "-0.045em" }}>{page.line}</div>
          <Logo height={60} />
        </div>
      }
    >
      <Seam left={page.colors[0]} right={page.colors[1]} at={split ? 50 : 66} height={630 - HEADER_H} />
      <div style={{ ...word, left: 42, bottom: 34, fontSize: size }}>{page.word}</div>
      {page.other && <div style={{ ...word, right: 46, bottom: 34, fontSize: size }}>{page.other}</div>}
      <Pic src={src} w={box.w} h={box.h} style={{ position: "absolute", left: box.left, top: box.top }} />
    </Frame>
  );
}
