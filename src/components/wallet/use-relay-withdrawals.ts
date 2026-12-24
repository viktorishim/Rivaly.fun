"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { relayWithdrawals, relayWithdrawPrice } from "@/app/wallet/relay-withdraw-actions";
import type { RelayWithdrawal } from "@/lib/relay/networks";
import type { WithdrawPriceResult } from "@/lib/relay/withdraw";
import { notifyWalletTransactionsChanged } from "@/lib/wallet/use-wallet-transactions";

const POLL_MS = 4_000;
const SEEN_KEY = "rivaly:withdrawals-seen";
const going = (w: RelayWithdrawal) => w.state === "moving" || w.state === "late";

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
 * The withdrawal to another network the Withdraw sheet should be showing, if
 * any: the one just sent, or on opening, one still on its way or whose ending
 * they haven't seen. The server holds the record, so a refresh loses nothing.
 */
export function useRelayWithdrawals({ open, onSettled }: { open: boolean; onSettled: () => void }) {
  const [current, setCurrent] = useState<RelayWithdrawal | null>(null);
  const looked = useRef(false);

  const check = useCallback(async () => {
    const list = await relayWithdrawals().catch(() => null);
    if (!list) return;
    const first = !looked.current;
    looked.current = true;
    const seen = readSeen();
    setCurrent((c) => (c ? (list.find((w) => w.id === c.id) ?? c) : first ? (list.find(going) ?? list.find((w) => !seen.includes(w.id)) ?? null) : null));
  }, []);

  useEffect(() => {
    if (!open) return;
    looked.current = false;
    const id = window.setTimeout(() => void check(), 0);
    return () => window.clearTimeout(id);
  }, [open, check]);

  const watching = open && current !== null && going(current);
  useEffect(() => {
    if (!watching) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void check();
    }, POLL_MS);
    return () => clearInterval(id);
  }, [watching, check]);

  const settled = current && !going(current) ? current.id : null;
  useEffect(() => {
    if (!settled) return;
    onSettled();
    notifyWalletTransactionsChanged();
  }, [settled, onSettled]);

  const start = useCallback((w: RelayWithdrawal) => {
    looked.current = true;
    setCurrent(w);
  }, []);
  /** Puts it away. One still going shows again the next time the sheet opens. */
  const dismiss = useCallback(() => {
    looked.current = true;
    if (current && !going(current)) markSeen(current.id);
    setCurrent(null);
  }, [current]);

  return { current, start, dismiss };
}

const TYPING_MS = 350;

/** What this amount comes to on that network. Null while it's being asked for. */
export function useWithdrawPrice(network: string | null, amountCents: number, enough: boolean): WithdrawPriceResult | null {
  const [read, setRead] = useState<{ key: string; result: WithdrawPriceResult } | null>(null);
  const key = network && enough ? `${network}:${amountCents}` : null;
  useEffect(() => {
    if (!key || !network) return;
    let on = true;
    const id = window.setTimeout(async () => {
      const result = await relayWithdrawPrice(network, amountCents).catch(() => ({ ok: false as const, error: "Check your connection and try again." }));
      if (on) setRead({ key, result });
    }, TYPING_MS);
    return () => {
      on = false;
      window.clearTimeout(id);
    };
  }, [key, network, amountCents]);
  return read && read.key === key ? read.result : null;
}
