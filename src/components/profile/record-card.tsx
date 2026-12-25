"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { CardNumbers } from "@/lib/player-card-client";
import { formatMoneyCompact, formatSignedMoney } from "@/lib/mock-data";
import { Skeleton } from "@/components/ui";
import type { HostStats } from "./use-host-stats";

const signed = (cents: number) =>
  cents === 0 ? "$0" : Math.abs(cents) >= 100_000 ? `${cents > 0 ? "+" : "−"}${formatMoneyCompact(Math.abs(cents))}` : formatSignedMoney(cents);

/** The last five results, oldest to newest, so the latest is where the eye ends. */
function Form({ form }: { form: ("W" | "L")[] }) {
  const last = form.slice(0, 5).reverse();
  const five = [...Array.from({ length: 5 - last.length }, () => null), ...last];
  return (
    <span className="flex gap-1">
      {five.map((r, i) => (
        <span
          key={i}
          role="img"
          aria-label={r === "W" ? "Win" : r === "L" ? "Loss" : "No result"}
          className={`flex h-6 w-6 items-center justify-center rounded-tag text-micro font-bold ${r === "W" ? "bg-money text-white" : r === "L" ? "bg-surface-3 text-secondary" : "edge-strong"}`}
        >
          {r}
        </span>
      ))}
    </span>
  );
}

function Stat({ value, label, tone = "text-foreground" }: { value: ReactNode; label: ReactNode; tone?: string }) {
  return (
    <>
      <span className={`block text-body font-semibold tabular-nums ${tone}`}>{value}</span>
      <span className="mt-0.5 flex items-center gap-1 text-caption text-secondary">{label}</span>
    </>
  );
}

/**
 * The record as a scoreline, from settled public rooms (the same numbers as
 * the Rivaly card), then rank, profit and hosting. `children` is the last
 * row: you against them.
 */
export function RecordCard({ card, host, isSelf, onOpenPnl, children }: { /** undefined while it loads, null when it could not be read. */ card: CardNumbers | null | undefined; host: HostStats | null; isSelf: boolean; onOpenPnl?: () => void; children?: ReactNode }) {
  const profit = card && <Stat value={signed(card.profit)} label={<>Profit &amp; loss{onOpenPnl && <Chevron />}</>} tone={card.profit > 0 ? "text-money-ink" : "text-foreground"} />;
  // Someone who shows what hosting earned them gets that; your own is in your Wallet.
  const earned = !isSelf && host?.earnings ? host.earnings : null;
  return (
    <section aria-label="Record" className="mt-5 rounded-card bg-surface edge">
      <div className="flex items-end justify-between gap-4 p-4">
        <div>
          <p className="font-display text-display leading-none tabular-nums text-foreground">
            {card === null ? "" : (card?.wins ?? 0)}
            <span className="mx-1 text-tertiary">–</span>
            {card === null ? "" : (card?.losses ?? 0)}
          </p>
          <p className="mt-2 text-label text-secondary">{card && card.played > 0 ? `Won–lost, ${Math.round((card.wins / card.played) * 100)}% right` : card === null ? "Couldn’t load this record" : "Won–lost"}</p>
        </div>
        <div className="flex flex-col items-end">
          <Form form={card?.form ?? []} />
          <p className="mt-2 text-label text-secondary">{card && card.played === 0 ? "No results yet" : "Last 5"}</p>
        </div>
      </div>
      {card === undefined && (
        <div className="mx-4 flex justify-between border-t border-line py-3" aria-hidden>
          <Skeleton className="h-10 w-20" />
          <Skeleton className="h-10 w-20" />
          <Skeleton className="h-10 w-20" />
        </div>
      )}
      {card && card.played > 0 && (
        <div className="mx-4 flex justify-between gap-3 border-t border-line">
          {card.rank !== null && (
            <Link href="/arena?tab=leaderboard" className="press block py-3">
              <Stat value={`#${card.rank}`} label="Leaderboard" />
            </Link>
          )}
          {onOpenPnl ? (
            <button type="button" onClick={onOpenPnl} className="press py-3 text-left">
              {profit}
            </button>
          ) : (
            <div className="py-3">{profit}</div>
          )}
          {host && (
            <div className="py-3">
              <Stat value={formatMoneyCompact(earned ?? host.pot)} label={earned ? "Earned hosting" : "In rooms hosted"} />
            </div>
          )}
        </div>
      )}
      {children}
    </section>
  );
}

export function Chevron({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className="text-tertiary" aria-hidden>
      <path d="M6 3.5 10.5 8 6 12.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
