import { Crest, Frame, HEADER_H, Logo, PAINT, Pic, Seam, fitSize } from "./kit-card-image";

// A shared room: the call and the badges on white, then Yes against No. Each
// side shows the faces on it and what they've put in; the slant leans with the
// money. After the result the winning side keeps its colour.

export interface ShareSide {
  count: number;
  cents: number;
  /** The first few people on this side, as images. */
  faces: string[];
}

export interface ShareRoom {
  call: string;
  fixture: string;
  home: { name: string; crest: string | null };
  away: { name: string; crest: string | null };
  yes: ShareSide;
  no: ShareSide;
  /** Which side won, "back" when every stake was returned, null while it's open. */
  result: "yes" | "no" | "back" | null;
  testMoney: boolean;
}

export const usd = (cents: number) => {
  const d = cents / 100;
  if (d >= 1_000_000) return `$${(d / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (d >= 10_000) return `$${(d / 1000).toFixed(1).replace(/\.0$/, "")}K`;
  return `$${d.toLocaleString("en-US", { maximumFractionDigits: d % 1 ? 2 : 0, minimumFractionDigits: d % 1 ? 2 : 0 })}`;
};

const DOT = 84;

export function roomPicture(r: ShareRoom) {
  const total = r.yes.cents + r.no.cents;
  const both = r.yes.count > 0 && r.no.count > 0;
  const lean = both && total > 0 ? Math.min(64, Math.max(36, (r.yes.cents / total) * 100)) : 50;
  const call = `${r.call.length > 80 ? `${r.call.slice(0, 79)}…` : r.call}${r.result ? "" : "?"}`;
  const one = fitSize(call, 780, 96);
  const size = one >= 62 ? one : fitSize(call, 780, 62, 2);
  return (
    <Frame
      header={
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: 1104 }}>
          <div style={{ display: "flex", flexDirection: "column", width: 796 }}>
            <div style={{ display: "flex", fontSize: size, lineHeight: 1, letterSpacing: "-0.045em" }}>{call}</div>
            <div style={{ display: "flex", alignItems: "center", marginTop: one >= 62 ? 20 : 16 }}>
              <Logo />
              <div style={{ display: "flex", marginLeft: 24, fontSize: fitSize(r.fixture, 620, 31), fontWeight: 500 }}>{r.fixture}</div>
            </div>
          </div>
          <div style={{ display: "flex", gap: 26 }}>
            <Crest team={r.home.name} src={r.home.crest} />
            <Crest team={r.away.name} src={r.away.crest} />
          </div>
        </div>
      }
    >
      <Seam left={r.result === "no" ? PAINT.yesFaded : PAINT.yes} right={r.result === "yes" ? PAINT.noFaded : PAINT.no} at={lean} height={630 - HEADER_H} />
      <Side room={r} side="yes" />
      <Side room={r} side="no" />
    </Frame>
  );
}

function Side({ room, side }: { room: ShareRoom; side: "yes" | "no" }) {
  const s = room[side];
  const faded = room.result !== null && room.result !== "back" && room.result !== side;
  const color = faded ? PAINT.ink : PAINT.white;
  const right = side === "no";
  const line =
    room.result === "back"
      ? s.count
        ? "Stake back"
        : "Nobody came"
      : room.result
        ? room.result === side
          ? "Called it"
          : "Missed it"
        : s.count
          ? `${usd(s.cents)}${room.testMoney ? " test money" : ""}`
          : "Take them on";
  const shown = s.count > 4 ? s.faces.slice(0, 3) : s.faces;
  const more = s.count - shown.length;
  const dots = [
    ...shown.map((f, i) => <Pic key={i} src={f} w={DOT} style={{ borderRadius: DOT, border: `4px solid ${PAINT.white}`, background: PAINT.white, objectFit: "cover", marginLeft: i ? -18 : 0 }} />),
    ...(more > 0
      ? [
          <div key="more" style={{ display: "flex", height: DOT, minWidth: DOT, padding: "0 14px", borderRadius: DOT, background: PAINT.white, color: PAINT.ink, fontSize: 34, alignItems: "center", justifyContent: "center", marginLeft: shown.length ? -18 : 0 }}>
            {`+${more}`}
          </div>,
        ]
      : []),
  ];
  return (
    <div style={{ display: "flex", flexDirection: "column", position: "absolute", top: 22, ...(right ? { right: 48, alignItems: "flex-end" } : { left: 48, alignItems: "flex-start" }), color }}>
      <div style={{ display: "flex", fontSize: 200, lineHeight: 0.92, letterSpacing: "-0.06em", ...(right ? { marginRight: -2 } : { marginLeft: -6 }) }}>{right ? "No" : "Yes"}</div>
      <div style={{ display: "flex", height: DOT, marginTop: 18 }}>
        {dots.length ? (
          dots
        ) : (
          <div style={{ display: "flex", width: DOT, height: DOT, borderRadius: DOT, border: `4px dashed ${color}`, alignItems: "center", justifyContent: "center", fontSize: 50, fontWeight: 500 }}>+</div>
        )}
      </div>
      <div style={{ display: "flex", marginTop: 12, fontSize: 42, lineHeight: 1 }}>{line}</div>
    </div>
  );
}
