import { ImageResponse } from "next/og";
import { FACE, fitSize, Logo, PAINT, shareFonts } from "@/components/share/kit-card-image";
import { signedInUser } from "@/app/wallet/relay-session";
import { allowance } from "@/lib/allowance";
import { createAdminClient } from "@/lib/supabase/admin";
import { readSlip } from "@/lib/tips/flow";
import { tipMoney } from "@/lib/tips/money";
import { svgDataUri } from "@/lib/brand";

// The slip as a picture to share, for the person it was sent to and nobody else.

const W = 1080;
const H = 1350;
const PAPER = { w: 860, h: 780 };
const mayDraw = allowance(12, 10_000);

/** The sheet of paper, torn along the bottom. */
function paper(): string {
  const n = 30;
  const step = PAPER.w / n;
  let d = `M0 0H${PAPER.w}V${PAPER.h - 20}`;
  for (let i = n; i > 0; i--) d += `L${(i - 0.5) * step} ${PAPER.h}L${(i - 1) * step} ${PAPER.h - 20}`;
  return svgDataUri(`<svg xmlns="http://www.w3.org/2000/svg" width="${PAPER.w}" height="${PAPER.h}"><path d="${d}Z" fill="#fffefb"/></svg>`);
}

function Row({ label, value }: { label: string; value: string }) {
  const long = value.length > 26;
  return (
    <div style={{ display: "flex", justifyContent: "space-between", marginTop: 18, fontSize: 42 }}>
      <div style={{ display: "flex", color: PAINT.muted, fontWeight: 500 }}>{label}</div>
      <div style={{ display: "flex", maxWidth: 520, fontSize: long ? 34 : 42, justifyContent: "flex-end", textAlign: "right" }}>{value}</div>
    </div>
  );
}

export async function GET(_: Request, { params }: { params: Promise<{ tipId: string }> }) {
  const { tipId } = await params;
  const me = await signedInUser();
  const slip = me ? await readSlip(createAdminClient(), me, tipId) : null;
  if (!slip) return new Response("Not found", { status: 404 });
  if (!mayDraw()) return new Response("Try again", { status: 503, headers: { "retry-after": "5" } });
  const title = `${slip.from?.name ?? "Someone"} tipped me.`;
  const amount = tipMoney(slip.amountCents);
  return new ImageResponse(
    (
      <div style={{ display: "flex", flexDirection: "column", width: W, height: H, padding: "84px 80px 72px", background: PAINT.yes, color: PAINT.white, fontFamily: FACE, fontWeight: 700, letterSpacing: "-0.03em" }}>
        <div style={{ display: "flex", fontSize: fitSize(title, W - 160, 128, 2), lineHeight: 0.98, height: 260, alignItems: "flex-start" }}>{title}</div>
        <div style={{ display: "flex", position: "relative", width: PAPER.w, height: PAPER.h, marginLeft: 30, transform: "rotate(-2.5deg)" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={paper()} width={PAPER.w} height={PAPER.h} alt="" style={{ position: "absolute", left: 0, top: 0 }} />
          <div style={{ display: "flex", flexDirection: "column", width: PAPER.w, padding: "60px 64px", color: PAINT.ink }}>
            <div style={{ display: "flex", fontSize: Math.min(280, Math.floor(1250 / amount.length)), lineHeight: 1, letterSpacing: "-0.06em" }}>{amount}</div>
            <div style={{ display: "flex", margin: "40px 0 22px", borderTop: `5px dashed ${PAINT.ink}` }} />
            {slip.note && <Row label="For" value={slip.note} />}
            {slip.from && <Row label="From" value={`@${slip.from.username}`} />}
            <Row label="In my wallet" value="Paid" />
          </div>
        </div>
        <div style={{ display: "flex", marginTop: "auto", justifyContent: "space-between", alignItems: "center", fontSize: 36 }}>
          <Logo color={PAINT.white} height={52} />
          <div style={{ display: "flex" }}>rivaly.fun</div>
        </div>
      </div>
    ),
    { width: W, height: H, fonts: await shareFonts(), headers: { "cache-control": "private, max-age=300" } },
  );
}
