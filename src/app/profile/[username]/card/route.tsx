import { cardVersion } from "@/lib/card-version";
import { answer, drawnOnce } from "@/lib/drawn";
import { drawPlayerCard } from "@/lib/player-card-picture";
import { getPlayerCard } from "@/lib/supabase/player-card";

const drawn = drawnOnce({ keepMs: 60_000 });

// The Rivaly card as one picture. The profile's card sheet asks for WebP
// (`as=webp`), a ninth of the PNG's weight. `v` is cardVersion(): while it
// matches what the card shows, the picture can be kept.
export async function GET(req: Request, { params }: { params: Promise<{ username: string }> }) {
  const { username } = await params;
  const q = new URL(req.url).searchParams;
  const as = q.get("as") === "webp" ? "webp" : "png";
  const card = await getPlayerCard(username).catch(() => undefined);
  if (card === undefined) return answer("busy");
  if (!card) return answer("missing");
  const version = cardVersion(card.name, card.avatarUrl, card);
  const outcome = await drawn(`${card.username}:${version}:${as}`, async () => async () => {
    const { file, whole } = await drawPlayerCard(card, as);
    return { body: new Uint8Array(file), type: `image/${as}`, cache: whole ? "public, max-age=3600, s-maxage=86400" : "public, max-age=60, s-maxage=60" };
  });
  // An address with an older version, or none, is checked again soon.
  if (typeof outcome === "object" && q.get("v") !== version) return answer({ ...outcome, cache: "public, max-age=60, s-maxage=60" });
  return answer(outcome);
}
