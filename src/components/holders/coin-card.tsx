"use client";

import Image from "next/image";
import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { BottomSheet } from "@/components/bottom-sheet";
import { Button, buttonClasses } from "@/components/ui";
import { HOLDER_MIN, TOKEN, TOKEN_PAGE } from "@/lib/token";
import face from "./coin-face.webp";

/** What the coin beside a name means, opened by tapping it. */
export function CoinCard({ open, name, onClose }: { open: boolean; name: ReactNode; onClose: () => void }) {
  const router = useRouter();
  return (
    <BottomSheet open={open} onClose={onClose} title={`${TOKEN.symbol} holder`}>
      <div className="flex flex-col items-center text-center">
        <Image src={face} alt="" sizes="144px" className="h-36 w-36" priority />
        <p className="mt-4 max-w-full truncate font-display text-title-1 font-bold text-foreground">{name}</p>
        <p className="mt-2 max-w-xs text-balance text-body-lg font-normal text-secondary">
          Holds at least {HOLDER_MIN.toLocaleString("en-GB")} {TOKEN.symbol}
        </p>
        <div className="mt-6 flex w-full flex-col gap-2">
          <Button
            variant="inverse"
            size="cta"
            onClick={() => {
              onClose();
              router.push("/holders");
            }}
          >
            Wear the coin
          </Button>
          <a href={TOKEN_PAGE} target="_blank" rel="noopener noreferrer" className={buttonClasses({ size: "cta" })}>
            {TOKEN.symbol} on {TOKEN.venue}
          </a>
        </div>
      </div>
    </BottomSheet>
  );
}
