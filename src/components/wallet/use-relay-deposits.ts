"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { relayDeposits } from "@/app/wallet/relay-actions";
import type { RelayDeposit } from "@/lib/relay/networks";
import { notifyWalletTransactionsChanged } from "@/lib/wallet/use-wallet-transactions";

/** Closer watch while money is moving. */
const POLL_MS = { waiting: 8_000, moving: 4_000 };
const SEEN_KEY = "rivaly:deposits-seen";

const going = (d: RelayDeposit) => d.state === "moving" || d.state === "late";

function readSeen(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function markSeen(id: string) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([id, ...readSeen().filter((x) => x !== id)].slice(0, 20)));
  } catch {
    // Private mode: it may be shown once more.
  }
}

/**
 * The deposit from another network the Deposit sheet should be showing, if
 * any: one still on its way (so closing or refreshing loses nothing), one that
 * was sent back or needs help, or one that turns up while the sheet is open.
 */
export function useRelayDeposits({ open, offered, onArrived }: { open: boolean; offered: boolean; onArrived: () => void }) {
  const [current, setCurrent] = useState<RelayDeposit | null>(null);
  /** Deposits that were already there when the sheet opened, or were put away. */
  const known = useRef<Set<string> | null>(null);

  const check = useCallback(async () => {
    const list = await relayDeposits().catch(() => null);
    if (!list) return;
    let next: RelayDeposit | undefined;
    if (known.current) {
      const before = known.current;
      next = list.find((d) => !before.has(d.id));
    } else {
      known.current = new Set(list.map((d) => d.id));
      const seen = readSeen();
      next = list.find(going) ?? list.find((d) => (d.state === "refunded" || d.state === "failed") && !seen.includes(d.id));
    }
    setCurrent((c) => (c ? (list.find((d) => d.id === c.id) ?? c) : (next ?? null)));
  }, []);

  useEffect(() => {
    if (!open) return;
    known.current = null;
    const id = window.setTimeout(() => void check(), 0);
    return () => window.clearTimeout(id);
  }, [open, check]);

  const watching = open && (current ? going(current) : offered);
  const every = current ? POLL_MS.moving : POLL_MS.waiting;
  useEffect(() => {
    if (!watching) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void check();
    }, every);
    return () => clearInterval(id);
  }, [watching, every, check]);

  const arrived = current?.state === "arrived" ? current.id : null;
  useEffect(() => {
    if (!arrived) return;
    onArrived();
    notifyWalletTransactionsChanged();
  }, [arrived, onArrived]);

  /** Puts the deposit away. It isn't shown again unless it's still going the next time the sheet opens. */
  const dismiss = useCallback(() => {
    setCurrent((c) => {
      if (c) {
        known.current?.add(c.id);
        if (!going(c)) markSeen(c.id);
      }
      return null;
    });
  }, []);

  return { current, dismiss };
}
