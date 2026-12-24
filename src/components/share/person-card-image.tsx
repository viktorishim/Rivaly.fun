import type { PlayerCardData } from "@/components/profile/player-card-image";
import { Frame, HEADER_H, Logo, PAINT, Pic, Seam, fitSize } from "./kit-card-image";

// A shared profile: their name on white, their record on blue, and their
// Rivaly card standing across both.

export function personPicture(p: PlayerCardData, shield: string | null) {
  const name = p.name.length > 24 ? `${p.name.slice(0, 23)}…` : p.name;
  const word = p.played > 0 ? `${p.wins}–${p.losses}` : "Take them on";
  return (
    <Frame
      header={
        <div style={{ display: "flex", flexDirection: "column", width: 690 }}>
          <div style={{ display: "flex", fontSize: fitSize(name, 690, 104), lineHeight: 1, letterSpacing: "-0.045em" }}>{name}</div>
          <div style={{ display: "flex", alignItems: "center", marginTop: 20 }}>
            <Logo />
            <div style={{ display: "flex", marginLeft: 24, fontSize: 31, fontWeight: 500 }}>{`@${p.username}`}</div>
          </div>
        </div>
      }
    >
      <Seam left={PAINT.yes} right={PAINT.sky} at={70} height={630 - HEADER_H} />
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", position: "absolute", left: 48, top: 0, height: 630 - HEADER_H, color: PAINT.white }}>
        <div style={{ display: "flex", fontSize: fitSize(word, 610, 200), lineHeight: 1, letterSpacing: "-0.055em", marginLeft: -4 }}>{word}</div>
        {p.played > 0 && (
          <div style={{ display: "flex", alignItems: "center", marginTop: 22, gap: 12 }}>
            {p.form.map((r, i) => (
              <div key={i} style={{ display: "flex", width: 64, height: 64, borderRadius: 64, alignItems: "center", justifyContent: "center", fontSize: 32, background: r === "W" ? PAINT.white : PAINT.yesFaded, color: r === "W" ? PAINT.yes : PAINT.ink }}>
                {r}
              </div>
            ))}
            {p.streak > 1 && <div style={{ display: "flex", marginLeft: 14, fontSize: 36 }}>{`${p.streak} in a row`}</div>}
          </div>
        )}
      </div>
      {shield && <Pic src={shield} w={404} h={571} style={{ position: "absolute", left: 756, top: 29 - HEADER_H }} />}
    </Frame>
  );
}
