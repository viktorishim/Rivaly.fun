import { allowance } from "./allowance.ts";

// Share pictures are the slowest thing the site makes, so each is drawn once
// and handed to everyone who asks for it over the next while. Only so many are
// drawn at a time; past that the caller answers with a picture already made.

export interface Picture {
  body: Uint8Array<ArrayBuffer>;
  type: string;
  cache: string;
}

export type Outcome = Picture | "missing" | "busy";

export interface DrawnOptions {
  /** How long a picture is handed out before it is drawn again. */
  keepMs: number;
  /** Pictures kept on this server. */
  keep?: number;
  /** New drawings on this server per ten seconds. */
  most?: number;
}

/**
 * `prepare` reads what the picture shows and returns how to draw it, or null
 * when there is nothing to show, so an address that leads nowhere never uses
 * up a drawing.
 */
export function drawnOnce({ keepMs, keep = 40, most = 12 }: DrawnOptions, now: () => number = Date.now) {
  const made = new Map<string, { at: number; picture: Picture }>();
  const running = new Map<string, Promise<Outcome>>();
  const mayDraw = allowance(most, 10_000, now);

  const make = async (key: string, prepare: () => Promise<(() => Promise<Picture>) | null>): Promise<Outcome> => {
    const draw = await prepare();
    if (!draw) return "missing";
    if (!mayDraw()) return "busy";
    const picture = await draw();
    made.delete(key);
    while (made.size >= keep) made.delete(made.keys().next().value!);
    made.set(key, { at: now(), picture });
    return picture;
  };

  return async (key: string, prepare: () => Promise<(() => Promise<Picture>) | null>): Promise<Outcome> => {
    const kept = made.get(key);
    if (kept && now() - kept.at < keepMs) return kept.picture;
    const already = running.get(key);
    if (already) return already;
    const run = make(key, prepare).finally(() => running.delete(key));
    running.set(key, run);
    return run;
  };
}

export async function pictureOf(res: Response, type: string, cache: string): Promise<Picture> {
  return { body: new Uint8Array(await res.arrayBuffer()), type, cache };
}

export const showPicture = ({ body, type, cache }: Picture): Response => new Response(body, { headers: { "Content-Type": type, "Cache-Control": cache } });

/** For pictures people ask for inside the app, which offers to try again. */
export function answer(outcome: Outcome): Response {
  if (outcome === "missing") return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (outcome === "busy") return new Response("Busy, try again", { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "5" } });
  return showPicture(outcome);
}
