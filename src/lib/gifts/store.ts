"use client";

import { useSyncExternalStore } from "react";
import { markGiftOpened, myGift } from "@/app/gifts/actions";
import { centsWithGift } from "./balance";

// The signed-in person's free stake, read once per visit and again after a
// stake. The top bar, wallet, stake panel and gift sheet all read it from here.

export interface GiftRoom {
  id: string;
  claim: string;
  home: string;
  away: string;
  kickoffAt: string;
  people: number;
  poolCents: number;
  /** The only side it works on for now, or null for either. */
  side: "yes" | "no" | null;
}
export interface MyGift {
  cents: number;
  expiresAt: string;
  opened: boolean;
  /** Already counted in their wallet balance. */
  inWallet: boolean;
  rooms: GiftRoom[];
}
interface State {
  gift: MyGift | null;
  open: boolean;
  /** Their wallet (cents) as a stake with the gift began; null when none is on its way. */
  before: number | null;
}

const NONE: State = { gift: null, open: false, before: null };
let state: State = NONE;
let owner: string | null = null;
let endTimer = 0;
const listeners = new Set<() => void>();
function set(next: Partial<State>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}
function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useGift(): State {
  return useSyncExternalStore(subscribe, () => state, () => NONE);
}

/** Reads this account's gift. Nothing shows if it can't be read. */
export async function loadGift(userId: string | null): Promise<MyGift | null> {
  owner = userId;
  window.clearTimeout(endTimer);
  if (!userId) {
    set(NONE);
    return null;
  }
  const gift = await myGift().catch(() => null);
  if (owner !== userId) return null; // someone else signed in meanwhile
  set({ gift, before: null });
  // It goes the moment it ends, even on a page left open.
  if (gift) endTimer = window.setTimeout(() => set(NONE), Math.max(0, Math.min(+new Date(gift.expiresAt) - Date.now(), 2 ** 31 - 1)));
  return gift;
}

/** A wallet balance (dollars) as shown, with the free stake in it. */
export const dollarsWithGift = (dollars: number, { gift, before }: State) => centsWithGift(dollars * 100, gift, before) / 100;

/** A stake with the gift is on its way. Ends when the gift is read again. */
export const giftLeaving = (walletCents: number) => set({ before: walletCents });

export const refreshGift = () => loadGift(owner);
export const openGift = () => state.gift && set({ open: true });
export const closeGift = () => set({ open: false });

export function giftOpened() {
  if (!state.gift || state.gift.opened) return;
  set({ gift: { ...state.gift, opened: true } });
  void markGiftOpened().catch(() => undefined);
}

/** "6 Jan", in the reader's own time. */
export const endsDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** "Tue 6 Jan, 10:00", in the reader's own time. */
export function endsLabel(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}, ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}
