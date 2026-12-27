"use client";

import { useEffect, useState } from "react";
import { Drawer } from "vaul";
import { openTipSlip } from "@/app/tips/actions";
import type { TipSlip } from "@/lib/tips/flow";
import { tipMoney } from "@/lib/tips/money";
import { closeSlip, openTip, useTipSlip } from "@/lib/tips/store";
import { APP_HOME, siteUrl } from "@/lib/site";
import { withRef } from "@/lib/referral";

// A tip you were sent, on the same paper as a match receipt: who, how much,
// what for, and that it's already in your wallet.

/** The torn edge along the bottom. */
const TEETH = (() => {
  const n = 28;
  const edge = Array.from({ length: n * 2 }, (_, i) => n * 2 - 1 - i).map((i) => `${((i / (n * 2)) * 100).toFixed(2)}% ${i % 2 ? "100%" : "calc(100% - 9px)"}`);
  return `polygon(0 0, 100% 0, 100% calc(100% - 9px), ${edge.join(", ")})`;
})();

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-6 text-title-3 leading-relaxed">
      <dt className="shrink-0 text-black/60">{label}</dt>
      <dd className="min-w-0 break-words text-right">{children}</dd>
    </div>
  );
}

export function TipSlipHost() {
  const request = useTipSlip();
  const id = request?.id;
  const [loaded, setLoaded] = useState<{ id: string; slip: TipSlip | null } | null>(null);
  const [sharing, setSharing] = useState(false);
  useEffect(() => {
    if (!id) return;
    let live = true;
    openTipSlip(id)
      .then((slip) => live && setLoaded({ id, slip }))
      .catch(() => live && setLoaded({ id, slip: null }));
    return () => {
      live = false;
    };
  }, [id]);
  const ready = loaded?.id === id;
  const slip = ready ? loaded?.slip : null;
  const from = slip?.from ?? null;

  async function share() {
    if (!slip || sharing) return;
    setSharing(true);
    try {
      const res = await fetch(`/tips/${slip.id}/card`);
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      const file = new File([blob], "rivaly-tip.png", { type: "image/png" });
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], text: withRef(siteUrl(APP_HOME)) });
      else {
        const href = URL.createObjectURL(blob);
        Object.assign(document.createElement("a"), { href, download: file.name }).click();
        window.setTimeout(() => URL.revokeObjectURL(href), 1000);
      }
    } catch {
      // A closed share sheet lands here too: nothing to report.
    } finally {
      setSharing(false);
    }
  }

  const button = "press flex h-14 flex-1 items-center justify-center rounded-control text-body-lg font-semibold disabled:opacity-60";
  return (
    <Drawer.Root open={request?.open === true} onOpenChange={(open) => !open && closeSlip()} repositionInputs={false}>
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-50 bg-scrim" />
        <Drawer.Content aria-describedby={undefined} className="fixed inset-x-0 bottom-0 z-50 mx-auto flex h-dvh max-w-lg flex-col bg-yes text-white outline-none md:h-[min(860px,94dvh)] md:rounded-t-sheet">
          <div className="flex justify-end px-3 pt-[max(env(safe-area-inset-top),12px)]">
            <button type="button" onClick={closeSlip} aria-label="Close" className="press flex h-11 w-11 items-center justify-center">
              <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
                <path d="M5 5l12 12M17 5 5 17" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-7">
            <Drawer.Title className="break-words font-display font-extrabold leading-none tracking-tighter" style={{ fontSize: "clamp(44px, 15vw, 64px)" }}>
              {ready && !slip ? (
                "We couldn't open this tip."
              ) : ready ? (
                <>
                  {from?.name ?? "Someone"} <br />
                  tipped you.
                </>
              ) : (
                "A tip for you."
              )}
            </Drawer.Title>
            {slip && (
              <div className="tip-slip my-8" style={{ filter: "drop-shadow(8px 14px 10px rgb(0 0 0 / 0.28))" }}>
                <div className="bg-white px-6 pb-9 pt-7 font-display font-bold text-black" style={{ clipPath: TEETH }}>
                  <p className="font-extrabold leading-none tracking-tighter tabular-nums" style={{ fontSize: "clamp(84px, 30vw, 128px)" }}>
                    {tipMoney(slip.amountCents)}
                  </p>
                  <div aria-hidden className="my-5 border-t-2 border-dashed border-black" />
                  <dl>
                    {slip.note && <Line label="For">{slip.note}</Line>}
                    {from && <Line label="From">@{from.username}</Line>}
                    <Line label="In your wallet">Paid</Line>
                  </dl>
                </div>
              </div>
            )}
          </div>
          {slip && (
            <div className="flex gap-2 px-5 pb-[max(env(safe-area-inset-bottom),24px)] pt-3">
              <button type="button" onClick={() => void share()} disabled={sharing} className={`${button} bg-white/20 text-white`}>
                {sharing ? "Making it…" : "Share"}
              </button>
              {from?.ready && (
                <button
                  type="button"
                  onClick={() => {
                    closeSlip();
                    openTip(from);
                  }}
                  className={`${button} bg-white text-black`}
                >
                  Tip back
                </button>
              )}
            </div>
          )}
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
