"use client";

import { useEffect, useState } from "react";
import { useCurrentUser } from "./current-user-provider";
import { useLiveWalletBalance } from "@/lib/wallet/use-live-balance";
import { useWallet } from "@/lib/wallet/wallet-context";
import { openTip } from "@/lib/tips/store";
import { formatUsdc } from "@/lib/wallet/format";
import { DepositSheet } from "./wallet/deposit-sheet";
import { WithdrawSheet } from "./wallet/withdraw-sheet";
import { readWithdrawResume } from "@/lib/withdraw-pin/resume";
import { GiftLine } from "./gifts/gift-line";
import { dollarsWithGift, useGift } from "@/lib/gifts/store";
import { WalletSetupButton } from "./wallet/wallet-setup-button";

// A live on-chain USDC balance and real deposit/withdraw flows through
// Dynamic + Elysium. An account without a wallet yet gets the setup prompt
// instead — there is no demo balance.
export function WalletActions({
  centered = false,
  hideBalance = false,
}: {
  centered?: boolean;
  // Profile's PNL card already shows this same balance in its own "Total
  // cash" row right above — repeating it here would just be the identical
  // number printed twice. Wallet's own page still shows it (default false).
  hideBalance?: boolean;
}) {
  const profile = useCurrentUser();
  const live = useLiveWalletBalance();
  const { tips } = useWallet();
  const free = useGift();
  const { gift } = free;
  const [mode, setMode] = useState<"deposit" | "withdraw" | null>(null);

  // Back from confirming it's them with Google: open the withdrawal again.
  useEffect(() => {
    const id = window.setTimeout(() => readWithdrawResume() && setMode("withdraw"), 0);
    return () => window.clearTimeout(id);
  }, []);

  if (!live.isReal) {
    return (
      <div className={centered ? "flex flex-col items-center text-center" : undefined}>
        {!hideBalance && (
          <>
            <p className="text-display font-display tabular-nums text-secondary">—</p>
            <p className="mb-4 mt-1 text-body text-secondary">Available balance</p>
          </>
        )}
        <WalletSetupButton next="/wallet" centered={centered} />
      </div>
    );
  }

  return (
    <div className={centered ? "flex flex-col items-center text-center" : undefined}>
      {!hideBalance && (
        <>
          <p className="text-display font-display tabular-nums text-foreground">
            {/* Never a confident "$0.00" before the first real read — see
                hasLoaded in wallet-context.tsx. */}
            {live.hasLoaded ? `${formatUsdc(dollarsWithGift(live.usdcBalance, free))} USDC` : "—"}
          </p>
          <p className="mt-1 text-body text-secondary">{gift ? "Balance" : "Available balance"}</p>
          <GiftLine />
        </>
      )}

      <div className={`flex gap-2 ${hideBalance ? "" : "mt-5"} ${centered ? "justify-center" : ""}`}>
        <button
          onClick={() => setMode(mode === "deposit" ? null : "deposit")}
          className="rounded-control bg-foreground px-5 py-3 text-body font-medium text-background transition-transform duration-150 ease-out active:scale-[0.97]"
        >
          Deposit
        </button>
        <button
          onClick={() => setMode(mode === "withdraw" ? null : "withdraw")}
          className="rounded-control border border-line-strong px-5 py-3 text-body font-medium text-foreground transition-transform duration-150 ease-out active:scale-[0.97]"
        >
          Withdraw
        </button>
        {tips && (
          <button
            onClick={() => openTip()}
            className="rounded-control border border-line-strong px-5 py-3 text-body font-medium text-foreground transition-transform duration-150 ease-out active:scale-[0.97]"
          >
            Tip
          </button>
        )}
      </div>

      {profile && (
        <>
          <DepositSheet open={mode === "deposit"} onClose={() => setMode(null)} />
          <WithdrawSheet
            open={mode === "withdraw"}
            onClose={() => setMode(null)}
            onSuccess={() => {
              live.refresh();
              setMode(null);
            }}
          />
        </>
      )}
    </div>
  );
}
