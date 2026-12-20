"use client";

import { useEffect, useRef, useState } from "react";
import { BottomSheet } from "@/components/bottom-sheet";
import { useWallet } from "@/lib/wallet/wallet-context";
import { notifyWalletTransactionsChanged } from "@/lib/wallet/use-wallet-transactions";
import { AddressQr } from "./address-qr";
import { useBeta } from "../beta/beta-provider";

// While this sheet is open the user is actively mid-deposit, so it's worth
// paying for a read every few seconds — that's what makes "it shows up the
// moment it confirms" true rather than a promise the UI doesn't keep.
// Passed to setInterval as a reference, so the balance update happens in a
// timer callback rather than synchronously inside the effect.
const POLL_MS = 6000;

// V1 deposit is "receive" only — show the wallet's own Elysium address and
// let the user send USDC to it: test USDC from the faucet on testnet, real
// USDC on mainnet. No
// exchange-linking or connect-external-wallet picker: pasting this address
// already covers "fund from a wallet you're already holding."
export function DepositSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { balanceAddress: address, usdcBalance, hasLoaded, realMoney, refresh } = useWallet();
  const { needsCode } = useBeta();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open || !address) return;
    const id = setInterval(refresh, POLL_MS);
    return () => clearInterval(id);
  }, [open, address, refresh]);

  // The balance moving while this sheet is open means a deposit just landed.
  // Tell the history list so it reconciles against the chain and shows the
  // new row, rather than waiting for the next visit to /wallet.
  const lastSeen = useRef<number | null>(null);
  useEffect(() => {
    if (!hasLoaded) return;
    const previous = lastSeen.current;
    lastSeen.current = usdcBalance;
    if (previous !== null && usdcBalance !== previous) notifyWalletTransactionsChanged();
  }, [usdcBalance, hasLoaded]);

  async function copyAddress() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard permission can be denied — the address is still
      // selectable text right above the button, so this never blocks.
    }
  }

  return (
    <BottomSheet open={open} onClose={onClose} title="Deposit">
      <div className="flex flex-col gap-4">
        <p className="text-body text-secondary">
          {realMoney === null
            ? "Checking your wallet…"
            : `Send ${realMoney ? "USDC on the Elysium network" : "test USDC on the Elysium testnet"} to your Rivaly wallet address. It shows up here a few seconds after it confirms.`}
        </p>
        {needsCode && realMoney && (
          <p className="rounded-control bg-surface-elevated px-4 py-3 text-caption text-secondary">
            <span className="font-semibold text-foreground">You don&rsquo;t have an access code yet.</span> You can deposit and withdraw, but you can&rsquo;t stake until
            you enter one.
          </p>
        )}

        {address && realMoney === null ? null : address ? (
          <>
            <div className="flex justify-center">
              <div className="rounded-card bg-white p-3">
                <AddressQr value={address} />
              </div>
            </div>
            <div className="rounded-control border border-line bg-surface-elevated px-4 py-3">
              <p className="break-all tabular-nums text-body text-foreground">{address}</p>
            </div>
            <button
              onClick={copyAddress}
              className="rounded-control bg-foreground px-4 py-3 text-body font-medium text-background active:scale-[0.97]"
              style={{ transition: "transform 150ms ease-out" }}
            >
              {copied ? "Copied" : "Copy address"}
            </button>
            {realMoney ? (
              <p className="text-caption text-secondary">
                Send only USDC, and only on Elysium. Other tokens won&apos;t show up here, and money sent on another network, such as Base
                or Solana, can be lost.
              </p>
            ) : (
            <p className="text-caption text-secondary">
              Testing on the Elysium testnet. Only Rivaly&apos;s test USDC works here — anything
              else sent to this address won&apos;t show up. Free test USDC:{" "}
              <a href="/faucet" className="underline hover:text-foreground">
                the faucet
              </a>
              .
            </p>
            )}
          </>
        ) : (
          // Only reachable when the profile genuinely has no wallet address
          // yet — Dynamic hadn't finished provisioning the embedded wallet
          // at the last sign-in. Each login re-checks and fills it in (see
          // dynamic-actions.ts), so signing out and back in is the actual
          // fix rather than waiting.
          <p className="text-body text-secondary">
            Your wallet isn&apos;t ready yet. Sign out and back in — that finishes setting it up.
          </p>
        )}
      </div>
    </BottomSheet>
  );
}
