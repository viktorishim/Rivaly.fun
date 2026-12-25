"use client";

import { useRef, useState } from "react";
import type { Profile } from "@/lib/types";
import { cardVersion } from "@/lib/card-version";
import type { CardNumbers } from "@/lib/player-card-client";
import { BottomSheet } from "./bottom-sheet";
import { Button } from "./ui";

// The Rivaly card is one picture from /profile/[username]/card: artwork,
// avatar, numbers and form arrive together (no text-then-image pop-in).
// Share sends that same picture as a PNG, which every chat app accepts.
export function RivalyScoreSheet({ open, onClose, profile, card }: { open: boolean; onClose: () => void; profile: Profile; card: CardNumbers | null | undefined }) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const picture = useRef<HTMLImageElement>(null);
  const version = card ? cardVersion(profile.displayName, profile.avatarUrl, card) : "0";
  const src = `/profile/${encodeURIComponent(profile.username)}/card?as=webp&v=${version}${tries ? `&try=${tries}` : ""}`;

  async function share() {
    if (!picture.current) return;
    setBusy(true);
    try {
      const blob = await asPng(picture.current);
      const file = new File([blob], `rivaly-${profile.username}.png`, { type: "image/png" });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], text: `${profile.displayName} on Rivaly` });
      } else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = file.name;
        a.click();
        URL.revokeObjectURL(a.href);
      }
    } catch {
      // cancelled
    } finally {
      setBusy(false);
    }
  }

  return (
    <BottomSheet open={open} onClose={onClose} title="Rivaly card">
      <div className="flex flex-col gap-5">
        <div className="relative mx-auto w-full max-w-[300px]" style={{ aspectRatio: "630 / 891" }}>
          {state === "loading" && <div className="absolute inset-0 skeleton rounded-[28px] bg-foreground/10" />}
          {state === "failed" ? (
            <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-4 text-center">
              <p className="text-body text-secondary">The card didn&rsquo;t load.</p>
              <Button
                variant="secondary"
                size="md"
                onClick={() => {
                  setTries((n) => n + 1);
                  setState("loading");
                }}
              >
                Try again
              </Button>
            </div>
          ) : (
            card !== undefined && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={src}
                ref={picture}
                src={src}
                alt={`${profile.displayName}'s Rivaly card`}
                onLoad={() => setState("ready")}
                onError={() => setState("failed")}
                className="absolute inset-0 h-full w-full object-contain transition-opacity duration-300"
                style={{ opacity: state === "ready" ? 1 : 0 }}
              />
            )
          )}
        </div>
        <p className="-mt-2 text-center text-caption text-secondary">From settled public rooms only. Rated after 3.</p>
        <button
          onClick={share}
          disabled={busy || state !== "ready"}
          className="rounded-full bg-foreground px-4 py-3 text-body font-semibold text-background transition-transform duration-150 active:scale-[0.97] disabled:opacity-60"
        >
          {busy ? "Preparing…" : "Share card"}
        </button>
      </div>
    </BottomSheet>
  );
}

/** The picture already on screen, as a PNG: nothing is downloaded again. */
function asPng(img: HTMLImageElement): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext("2d")!.drawImage(img, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("no picture"))), "image/png"));
}
