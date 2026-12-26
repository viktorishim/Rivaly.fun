"use client";

import { useSyncExternalStore } from "react";

// Opens the tip sheet, or a tip you were sent, from anywhere: both are mounted
// once at the Nav root, so they never sit inside a blurred or clipped parent.

export interface TipFor {
  id: string;
  name: string;
  avatar: string | null;
  username?: string;
}

/** What was on screen when confirming with Google took them away from the page. Never a PIN. */
export interface TipResume {
  cents: number;
  note: string;
  change: boolean;
}

export interface TipRequest {
  /** Goes up with each opening, so each one starts clean. */
  n: number;
  open: boolean;
  person: TipFor | null;
  roomId: string | null;
  resume: TipResume | null;
}

const NONE: TipRequest = { n: 0, open: false, person: null, roomId: null, resume: null };
let request = NONE;
let slip: { id: string; open: boolean } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};

export const useTipRequest = () => useSyncExternalStore(subscribe, () => request, () => NONE);
export const useTipSlip = () => useSyncExternalStore(subscribe, () => slip, () => null);

export function openTip(person: TipFor | null = null, roomId: string | null = null, resume: TipResume | null = null) {
  request = { n: request.n + 1, open: true, person, roomId, resume };
  emit();
}
export function closeTip() {
  request = { ...request, open: false };
  emit();
}
export function openSlip(id: string) {
  slip = { id, open: true };
  emit();
}
export function closeSlip() {
  slip = slip && { ...slip, open: false };
  emit();
}

const KEY = "rivaly-tip-resume";
const MAX_AGE_MS = 10 * 60_000;

export function saveTipResume(r: TipResume & { person: TipFor; roomId: string | null }) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...r, at: Date.now() }));
  } catch {
    // Private mode or full storage: they start the tip again.
  }
}
export function clearTipResume() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {}
}
/** Back from Google: opens the tip where it was. */
export function reopenTip() {
  try {
    const r = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as (TipResume & { person: TipFor; roomId: string | null; at: number }) | null;
    clearTipResume();
    if (r && typeof r.person?.id === "string" && Number.isInteger(r.cents) && Date.now() - r.at < MAX_AGE_MS) {
      openTip(r.person, r.roomId, { cents: r.cents, note: String(r.note ?? ""), change: r.change === true });
    }
  } catch {}
}
