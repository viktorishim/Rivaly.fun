import { allowance } from "./allowance.ts";
import { sharedRead } from "./shared-read.ts";

// Signed-out visitors all see the same Home and the same public room, so they
// share one finished page instead of each having it drawn again. A request
// with no session cookie is pointed here by the rewrites in next.config.ts;
// anyone with an account still gets their own page, drawn live.
//
// The page is fetched with no cookies, so it only ever holds what anyone may
// see: a private room can't get into a shared copy. What changes after it was
// drawn (scores, pools) is brought up to date by the page itself.

/** Marks our own request for the page, so it isn't pointed back here. */
export const FRESH_HEADER = "x-fresh-page";
/** The same page, drawn for this one visitor. */
export const FRESH_PARAM = "fresh";

/** Next puts the page's title and share tags in the head for link-preview readers, which suits a copy everyone gets. */
const READER = "RivalyPages/1.0 (like Twitterbot)";
const FRESH_MS = 8_000;
const RETRY_MS = 3_000;
const LONGEST_MS = 12_000;
const MOST_PAGES = 40;

/** Kept for ten seconds near the visitor; then the older copy is shown while a new one is fetched. */
const AT_THE_EDGE = "max-age=10, stale-while-revalidate=300";
/** Browsers ask every time, so signing in shows your own page at once. */
const IN_THE_BROWSER = "private, no-cache, no-store, max-age=0, must-revalidate";

export interface ReadyPage {
  html: string;
  /** Early hints for the fonts and styles, as the page itself sends them. */
  link: string | null;
}

async function draw(url: string): Promise<ReadyPage> {
  const res = await fetch(url, {
    headers: { [FRESH_HEADER]: "1", "user-agent": READER, accept: "text/html" },
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(LONGEST_MS),
  });
  if (res.status !== 200 || !res.headers.get("content-type")?.startsWith("text/html")) throw new Error(`page answered ${res.status}`);
  const html = await res.text();
  // Never share half a page.
  if (!html.trimEnd().endsWith("</html>")) throw new Error("page was cut short");
  return { html, link: res.headers.get("link") };
}

/** Shown when there is no copy and enough pages are being drawn already: a few words that try again by themselves. */
const MOMENT = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="4"><title>Rivaly</title><style>body{margin:0;min-height:100vh;display:grid;place-content:center;text-align:center;font:16px/1.5 system-ui,sans-serif;background:#0b0b0c;color:#fff}p{margin:4px 0}</style></head><body><p><b>Rivaly is busy right now</b></p><p>This page will open by itself in a few seconds.</p></body></html>`;

/** Sent when a page can't be looked up right now. */
export const busyPage = () => new Response(MOMENT, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "4" } });

export function readyPages(load: (url: string) => Promise<ReadyPage> = draw, mayDraw: () => boolean = allowance(3, 10_000)) {
  const pages = new Map<string, () => Promise<ReadyPage>>();
  const page = (url: string) => {
    const read = pages.get(url) ?? sharedRead(() => load(url), { freshMs: FRESH_MS, retryMs: RETRY_MS });
    // Most recently asked for last; the one nobody has wanted longest goes first.
    pages.delete(url);
    pages.set(url, read);
    if (pages.size > MOST_PAGES) pages.delete(pages.keys().next().value!);
    return read();
  };

  /** `finish` fills in what differs between addresses that share a page. */
  return async function respond(request: Request, path: string, finish: (html: string) => string = (html) => html): Promise<Response> {
    const url = new URL(path, new URL(request.url).origin).toString();
    try {
      const { html, link } = await page(url);
      return new Response(finish(html), {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": IN_THE_BROWSER,
          "Vercel-CDN-Cache-Control": AT_THE_EDGE,
          ...(link ? { Link: link } : {}),
        },
      });
    } catch {
      // No copy to show. A few visitors get the page drawn for them; past that
      // it would only slow down whatever is already struggling.
      if (!mayDraw()) return busyPage();
      return new Response(null, { status: 307, headers: { Location: `${path}?${FRESH_PARAM}=1`, "Cache-Control": "no-store" } });
    }
  };
}

export const readyPage = readyPages();
