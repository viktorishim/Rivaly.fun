import { ImageResponse } from "next/og";
import { SIZE, crestFor, faceFor, shareFonts } from "@/components/share/kit-card-image";
import { roomPicture, type ShareSide } from "@/components/share/room-card-image";
import { isTestRoom } from "@/lib/chain/test-room";
import { drawnOnce, pictureOf, showPicture, type Picture } from "@/lib/drawn";
import { siteUrl } from "@/lib/site";
import type { Match } from "@/lib/types";
import type { RoomWithTotals } from "@/lib/supabase/room-mapper";
import { getMatchById } from "@/lib/supabase/matches";
import { getRoomById } from "@/lib/supabase/rooms";
import { getSideFaces } from "@/lib/supabase/side-faces";

// What a shared room unfurls as (WhatsApp, X, iMessage): the call, and the
// people on each side of it right now. A private room shows nothing about
// itself (link previews are fetched signed out, so it isn't readable here
// anyway).
export const size = SIZE;
export const contentType = "image/png";
export const alt = "A prediction room on Rivaly";

const drawn = drawnOnce({ keepMs: 30_000 });

export default async function Image({ params }: { params: Promise<{ roomId: string }> }) {
  const { roomId } = await params;
  const outcome = await drawn(roomId.toLowerCase(), () => preview(roomId)).catch(() => "busy" as const);
  return typeof outcome === "string" ? Response.redirect(siteUrl("/share/room.png")) : showPicture(outcome);
}

async function preview(roomId: string): Promise<(() => Promise<Picture>) | null> {
  const room = await getRoomById(roomId).catch(() => undefined);
  const match = room ? await getMatchById(room.matchId).catch(() => undefined) : undefined;
  return room && match && room.visibility === "public" ? () => draw(room, match) : null;
}

async function draw(room: RoomWithTotals, match: Match): Promise<Picture> {
  const fonts = await shareFonts();
  const [people, home, away, testMoney] = await Promise.all([getSideFaces(room.id), crestFor(match.homeTeam), crestFor(match.awayTeam), isTestRoom(room.id)]);
  const side = async (k: "yes" | "no"): Promise<ShareSide> => ({
    count: people[k].count,
    cents: (k === "yes" ? room.yesTotalCents : room.noTotalCents) ?? 0,
    faces: await Promise.all(people[k].first.map((p) => faceFor(p, 168))),
  });
  const [yes, no] = await Promise.all([side("yes"), side("no")]);

  const closed = room.status === "settled" || room.status === "refunded" || room.status === "cancelled";
  const won = room.status === "settled" && yes.cents > 0 && no.cents > 0 && (room.resolvedOutcome === "yes" || room.resolvedOutcome === "no") ? room.resolvedOutcome : null;
  const scored = match.status === "finished" && match.homeScore != null && match.awayScore != null;
  const day = new Date(match.kickoffAt).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).replace(",", "");
  const fixture = scored ? `${match.homeTeam} ${match.homeScore}–${match.awayScore} ${match.awayTeam}, full time` : `${match.homeTeam} v ${match.awayTeam}, ${day}`;

  const picture = new ImageResponse(
    roomPicture({
      call: room.prediction,
      fixture,
      home: { name: match.homeTeam, crest: home },
      away: { name: match.awayTeam, crest: away },
      yes,
      no,
      result: closed ? (won ?? "back") : null,
      testMoney,
    }),
    { ...size, fonts },
  );
  return pictureOf(picture, contentType, "public, max-age=0, s-maxage=30");
}
