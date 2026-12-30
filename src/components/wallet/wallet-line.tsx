"use client";

import { formatMoney } from "@/lib/mock-data";
import { openQuickDeposit } from "@/lib/quick-deposit-store";
import { GiftMark } from "../gifts/gift-button";
import { useWallet } from "@/lib/wallet/wallet-context";

// Rivaly's own Test USDC faucet — where test money comes from while Rivaly
// runs on the Elysium testnet. Never offered on mainnet.
const FAUCET_URL = "/faucet";

/**
 * "Wallet $X USDC", under the stake. When the stake doesn't fit,
 * the fix is right there: open the same receive sheet as the top-bar "+"
 * (address + QR), or go grab test USDC from the faucet. Renders nothing
 * for signed-out visitors — the primary button already says what's next.
 */
export function WalletLine({
  needCents,
  signedIn,
  availableCents,
  hasLoaded,
  giftCents = 0,
}: {
  needCents: number;
  signedIn: boolean;
  availableCents: number | null;
  hasLoaded: boolean;
  /** Free stake included in the amount (founders rooms only). */
  giftCents?: number;
}) {
  const { realMoney } = useWallet();
  if (!signedIn) return null;
  const short = hasLoaded && availableCents !== null && availableCents < needCents;
  const own = needCents - giftCents;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-card bg-surface px-4 py-3 edge">
      <p className="text-body">
        <span className="text-secondary">Wallet </span>
        <span className="font-semibold tabular-nums text-foreground">
          {hasLoaded && availableCents !== null ? formatMoney(availableCents) : "…"}
        </span>
        <span className="text-secondary"> USDC</span>
        {short && <span className="ml-1.5 text-caption text-no-ink">Not enough for this stake</span>}
      </p>
      {short && (
        <span className="flex items-center gap-3">
          {realMoney === false && (
            <a href={FAUCET_URL} className="hover-link text-caption text-secondary underline underline-offset-2">
              Free test USDC
            </a>
          )}
          <button
            type="button"
            onClick={openQuickDeposit}
            className="inline-flex h-10 items-center rounded-control px-3 text-label font-semibold text-money-ink outline outline-1 -outline-offset-1 outline-money transition-[transform,background-color] duration-100 ease-out hover:bg-money-tint active:scale-[0.97]"
          >
            Add USDC
          </button>
        </span>
      )}
      {giftCents > 0 && !short && own >= 0 && (
        <p className="flex w-full items-center gap-2 text-caption text-secondary">
          <GiftMark size={18} />
          {own > 0 ? `${formatMoney(giftCents)} free stake + ${formatMoney(own)} of yours` : "This one’s on us: your free stake"}
        </p>
      )}
    </div>
  );
}
