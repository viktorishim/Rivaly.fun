"use client";

import { useCallback, useEffect, useState } from "react";
import type { Profile } from "@/lib/types";
import { elysiumWalletHistory } from "@/app/wallet/elysium-history-actions";
import { elysiumTxUrl } from "@/lib/chain/config";

export interface WalletTransactionRow {
  id: string;
  type: "deposit" | "withdrawal";
  amountMicros: number;
  counterpartyAddress: string | null;
  txSignature: string;
  createdAt: string;
  /** What the row is, for the list ("Deposit", "Stake into a room", …). */
  label: string;
  /** Where to check it: the chain's explorer. */
  href: string | null;
}

const LABELS = { deposit: "Deposit", withdrawal: "Withdrawal", stake: "Stake into a room", payout: "Payout from a room" } as const;

// The history list and the balance live in separate components, so a
// withdrawal completing in one has to tell the other to re-read. Same
// window-event convention used elsewhere rather than a second
// state-management approach.
const CHANGED_EVENT = "rivaly-wallet-transactions-change";

export function notifyWalletTransactionsChanged() {
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

export function useWalletTransactions(profile: Profile | null) {
  // The Elysium wallet's history, as its balance is the one shown.
  const isReal = profile?.elysium === true && profile?.evmWalletAddress != null;
  const [rows, setRows] = useState<WalletTransactionRow[]>([]);
  const [isLoading, setIsLoading] = useState(isReal);

  const load = useCallback(async () => {
    // The server catches the log up to the chain and returns it labelled.
    try {
      const list = await elysiumWalletHistory();
      setRows(
        list.map((r) => ({
          id: r.id,
          type: r.incoming ? "deposit" : "withdrawal",
          amountMicros: r.amountMicros,
          counterpartyAddress: null,
          txSignature: r.txHash,
          createdAt: r.createdAt,
          label: r.tip ? (r.incoming ? `Tip from ${r.tip}` : `Tip to ${r.tip}`) : LABELS[r.label],
          href: elysiumTxUrl(r.txHash),
        })),
      );
    } catch {
      // Keep what's shown; the next load tries again.
    }
    setIsLoading(false);
  }, []);

  useEffect(() => {
    if (!isReal || !profile) return;
    // One-shot fetch on mount/profile-change, reconciling against the chain
    // first — no data-fetching library is installed in this project yet, so
    // this is the standard React pattern (fetch, then setState once it
    // resolves). The lint rule can't see that load()'s own setState calls
    // happen after its internal await, only that load() is reachable here.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [isReal, profile, load]);

  // Re-read when something elsewhere in the app logs a transaction. setState
  // inside a listener callback is exactly the subscribe-to-an-external-system
  // shape effects are meant for, so nothing to work around here.
  useEffect(() => {
    if (!isReal || !profile) return;
    const onChanged = () => void load();
    window.addEventListener(CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(CHANGED_EVENT, onChanged);
  }, [isReal, profile, load]);

  // Called from user-triggered event handlers (e.g. after a withdrawal
  // completes), never from an effect body — safe to set state synchronously
  // here.
  const refresh = useCallback(() => {
    if (!profile) return;
    setIsLoading(true);
    void load();
  }, [profile, load]);

  if (!isReal) {
    return { isReal: false as const, transactions: [] as WalletTransactionRow[], isLoading: false, refresh: () => {} };
  }

  return { isReal: true as const, transactions: rows, isLoading, refresh };
}
