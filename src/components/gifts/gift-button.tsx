"use client";

import { useId } from "react";
import { openGift, useGift } from "@/lib/gifts/store";
import { formatMoney } from "@/lib/mock-data";

// The gift in the top bar: a small solid box in the two sides' colours, with
// light passing over it every few seconds. There only while there's a gift to use.
export function GiftButton() {
  const { gift } = useGift();
  if (!gift) return null;
  return (
    <button type="button" onClick={openGift} aria-label={`Your ${formatMoney(gift.cents)} free stake`} className="press relative flex h-6 w-6 items-center justify-center before:absolute before:-inset-2.5">
      <GiftMark />
    </button>
  );
}

export function GiftMark({ size = 24 }: { size?: number }) {
  const clip = useId();
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} className="gift-mark" aria-hidden>
      <defs>
        <clipPath id={clip}>
          <path d="M3 8.5A1.5 1.5 0 0 1 4.5 7h15A1.5 1.5 0 0 1 21 8.500V11h-1v8.500a1.5 1.5 0 0 1-1.5 1.500h-13A1.5 1.5 0 0 1 4 19.500V11H3Z" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <path d="M3 7h18v14H3Z" fill="var(--yes)" />
        <path d="M14 7h7v14H10Z" fill="var(--no)" />
        <path d="M3 11h18v1.200H3Z" fill="#000" opacity="0.25" />
        <path d="M10.5 7h3v14h-3Z" fill="#fff" />
        <path className="gift-mark-shine" d="M-7 5h4l-3 18h-4Z" fill="#fff" opacity="0.75" />
      </g>
      <path d="M12 7C9.5 7 6.8 6 7 4.2 7.2 2.5 9.7 2.6 10.8 4.3 11.5 5.3 11.9 6.3 12 7Zm0 0c2.5 0 5.2-1 5-2.8-.2-1.7-2.7-1.6-3.8.1C12.5 5.3 12.1 6.3 12 7Z" fill="var(--foreground)" />
    </svg>
  );
}
