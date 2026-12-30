"use client";

import { endsDay, openGift, useGift } from "@/lib/gifts/store";
import { formatMoney } from "@/lib/mock-data";
import { GiftMark } from "./gift-button";

/** Under the wallet balance: what part of it is the free stake, and its rules. */
export function GiftLine() {
  const { gift } = useGift();
  if (!gift) return null;
  return (
    <button type="button" onClick={openGift} className="press-row mt-4 flex w-full items-center gap-3 rounded-card bg-surface px-4 py-3 text-left edge">
      <GiftMark size={28} />
      <span className="min-w-0 flex-1">
        <span className="block text-body font-semibold text-foreground">Includes a {formatMoney(gift.cents)} free stake</span>
        <span className="mt-0.5 block text-caption text-secondary">Founders rooms only · ends {endsDay(gift.expiresAt)}</span>
      </span>
      <span className="text-label font-semibold text-foreground">Use it</span>
    </button>
  );
}
