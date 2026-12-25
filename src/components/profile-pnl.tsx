"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { BottomSheet } from "./bottom-sheet";
import { PnlChart, type PnlPoint } from "./profile/pnl-chart";

/** Your profit and loss over time (my_pnl: one point per settled room). Read when it's first opened. */
export function ProfilePnlSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [points, setPoints] = useState<PnlPoint[] | null>(null);
  const [now] = useState(() => Date.now());

  useEffect(() => {
    if (!open || points) return;
    let cancelled = false;
    void createClient()
      .rpc("my_pnl")
      .then(({ data }) => {
        if (cancelled) return;
        const rows = (data ?? []) as { at: string; profit_cents: number | string }[];
        setPoints(rows.map((r) => ({ at: +new Date(r.at), cents: Number(r.profit_cents) })).filter((p) => Number.isFinite(p.at)));
      });
    return () => {
      cancelled = true;
    };
  }, [open, points]);

  return (
    <BottomSheet open={open} onClose={onClose} title="Your results">
      <PnlChart points={points} now={now} />
    </BottomSheet>
  );
}
