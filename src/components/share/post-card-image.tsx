import { FACE, Logo, PAINT, Pic, SIZE, Seam, fitSize } from "./kit-card-image";

// A shared take: who said it and what they said on white, then the side they
// took and the call it was about. Once the match is over it says how it went.

const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BAND = 220;

export interface CardPost {
  body: string;
  side: "yes" | "no" | null;
  author: { display_name: string; username: string | null; avatar_url: string | null } | null;
  room: { prediction: string; status: string; resolved_outcome: string | null } | null;
}

export function postPicture(post: CardPost, face: string) {
  const name = post.author ? (UUIDISH.test(post.author.display_name) ? `@${post.author.username}` : post.author.display_name) : "Rivaly";
  const said = post.body.replace(/\s+/g, " ").trim();
  const body = said ? (said.length > 170 ? `${said.slice(0, 167)}…` : said) : (post.room?.prediction ?? "Who thinks differently than you?");
  const size = body.length <= 24 ? fitSize(body, 1104, 104) : body.length <= 60 ? 76 : body.length <= 110 ? 58 : 46;
  const { side, room } = post;
  const settled = room?.status === "settled" && (room.resolved_outcome === "yes" || room.resolved_outcome === "no");
  const result = settled && side ? (side === room.resolved_outcome ? "Called it" : "Missed it") : null;
  const missed = result === "Missed it";
  const left = side === "no" ? (missed ? PAINT.noFaded : PAINT.no) : missed ? PAINT.yesFaded : PAINT.yes;
  const word = side ? (side === "yes" ? "Yes" : "No") : room ? "Room" : "Arena";
  return (
    <div style={{ display: "flex", flexDirection: "column", ...SIZE, background: PAINT.white, color: PAINT.ink, fontFamily: FACE, fontWeight: 700, letterSpacing: "-0.02em" }}>
      <div style={{ display: "flex", flexDirection: "column", height: SIZE.height - BAND, padding: "40px 48px 24px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center" }}>
            <Pic src={face} w={84} style={{ borderRadius: 84, objectFit: "cover" }} />
            <div style={{ display: "flex", marginLeft: 20, fontSize: 40 }}>{name.length > 24 ? `${name.slice(0, 23)}…` : name}</div>
          </div>
          <Logo height={42} />
        </div>
        <div style={{ display: "flex", flex: 1, alignItems: "center", fontSize: size, lineHeight: 1.08, letterSpacing: "-0.04em" }}>{body}</div>
      </div>
      <div style={{ display: "flex", position: "relative", width: SIZE.width, height: BAND }}>
        <Seam left={left} right={side === "no" ? PAINT.yes : PAINT.sky} at={room ? 38 : 66} height={BAND} />
        <div style={{ display: "flex", alignItems: "center", width: SIZE.width, height: BAND, padding: "0 48px", color: PAINT.white }}>
          <div style={{ display: "flex", width: room ? 480 : 1104, fontSize: room && !side ? 140 : 170, lineHeight: 1, letterSpacing: "-0.055em", color: missed ? PAINT.ink : PAINT.white }}>{word}</div>
          {room && (
            <div style={{ display: "flex", flexDirection: "column", width: 624, color: side === "no" ? PAINT.white : PAINT.ink }}>
              <div style={{ display: "flex", fontSize: fitSize(room.prediction, 624, 52, room.prediction.length > 26 ? 2 : 1), lineHeight: 1.05 }}>{room.prediction}</div>
              {result && <div style={{ display: "flex", marginTop: 10, fontSize: 40, fontWeight: 500 }}>{result}</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
