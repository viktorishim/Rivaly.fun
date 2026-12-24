import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MAINNET } from "@/lib/mainnet";
import { TWITTER_BASE } from "@/lib/seo";
import { SITE_NAME, siteUrl } from "@/lib/site";

// rivaly.fun/mainnet: the countdown to real money. Like the landing page, one
// finished HTML document from a route handler, outside the app's layout, so it
// opens at once. The facts come from lib/mainnet.ts.
//
//   src/mainnet/mainnet.html   the markup
//   src/mainnet/mainnet.css    the styles
//   src/mainnet/mainnet.js     the clock
// It borrows the landing page's logo, font, night clouds and floodlights.
export const dynamic = "force-static";

// Each path is written out in full so the build packs the file with the server code.
const readLanding = () => readFileSync(join(process.cwd(), "src/landing/landing.html"), "utf8");
const readMarkup = () => readFileSync(join(process.cwd(), "src/mainnet/mainnet.html"), "utf8");
const readCss = () => readFileSync(join(process.cwd(), "src/mainnet/mainnet.css"), "utf8");
const readScript = () => readFileSync(join(process.cwd(), "src/mainnet/mainnet.js"), "utf8");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

// Keeps one of the page's two moments and drops the other, so nothing reads as live before it is.
const moment = (html: string, live: boolean) =>
  html
    .replace(live ? /<!--soon-->[\s\S]*?<!--\/soon-->/g : /<!--live-->[\s\S]*?<!--\/live-->/g, "")
    .replace(/<!--\/?(soon|live)-->/g, "")
    .replace(/^<!--[\s\S]*?-->\n/, "");

// The pitchside boards: one line, repeated so it runs the whole width of any screen.
const board = (live: boolean) => {
  const line = live ? "Real money is live · Pick a side · Rivaly" : `Real money kicks off ${MAINNET.dayShort}, ${MAINNET.time} · Pick a side · Rivaly`;
  return Array(4).fill(line).join(" · ");
};

export function GET() {
  const live = MAINNET.live;
  const logo = readLanding().match(/<svg id="navlogo"[\s\S]*?<\/svg>/)?.[0].replace(' id="navlogo"', "") ?? "Rivaly";
  const body = moment(readMarkup(), live)
    .replace("{{LOGO}}", logo)
    .replace(/\{\{DAY_SHORT\}\}/g, MAINNET.dayShort)
    .replace(/\{\{DAY\}\}/g, MAINNET.day)
    .replace(/\{\{DATE\}\}/g, MAINNET.date)
    .replace(/\{\{TIME\}\}/g, MAINNET.time)
    .replace(/\{\{NETWORK\}\}/g, MAINNET.network)
    .replace(/\{\{BOARD\}\}/g, board(live));
  const title = esc(live ? "Real money is live on Rivaly" : `Real money kicks off on Rivaly, ${MAINNET.day.replace("\u00a0", " ")}`);
  const description = esc(
    live
      ? `Rivaly is live with real money on ${MAINNET.network}. Pick a side, someone takes the other, and the winner is paid in USDC.`
      : `Rivaly goes live with real money on ${MAINNET.day.replace("\u00a0", " ")} at ${MAINNET.time}. Pick a side, someone takes the other, and the winner is paid in USDC.`,
  );
  const url = siteUrl("/mainnet");
  const image = siteUrl("/mainnet/og.jpg");

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${title}</title>
<meta name="description" content="${description}">
<link rel="canonical" href="${url}">
<meta name="robots" content="index,follow,max-image-preview:large">
<meta name="theme-color" content="#060c2c">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${SITE_NAME}">
<meta property="og:locale" content="en_GB">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:image" content="${image}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="A floodlit stadium at night, with Rivaly's scoreboard showing kick-off at 14:00 UTC">
<meta name="twitter:card" content="${TWITTER_BASE.card}">
<meta name="twitter:site" content="${TWITTER_BASE.site}">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-icon.png">
<link rel="preload" href="/landing/fonts/mona-sans.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/landing/sky/mast_off.webp" as="image">
<style>${readCss()}</style>
</head>
<body${live ? ' class="live" data-live="1"' : ""} data-at="${MAINNET.at}">
${body}<script>${readScript()}</script>
</body>
</html>
`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}
