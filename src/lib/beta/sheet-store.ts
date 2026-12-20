"use client";

import { useSyncExternalStore } from "react";
import { track } from "@/lib/analytics/track";
import { readCode } from "./code";

// Whether the access code sheet is open. It's mounted once in Nav, so the
// stake panel, the create flow and the wallet can all open the same one.
let open = false;
const listeners = new Set<() => void>();

function set(next: boolean) {
  open = next;
  listeners.forEach((l) => l());
}

export function openBetaSheet(from: string) {
  track("beta_code_opened", { from });
  set(true);
}

export function closeBetaSheet() {
  set(false);
}

export function useBetaSheetOpen(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => open,
    () => false,
  );
}

// A code that came in a link, kept for this tab while its owner signs in.
const KEY = "rivaly:beta-code";

export function keepCode(code: string) {
  try {
    sessionStorage.setItem(KEY, code);
  } catch {
    // Storage blocked: they type the code after signing in.
  }
}

export function keptCode(): string {
  try {
    return readCode(sessionStorage.getItem(KEY) ?? "") ?? "";
  } catch {
    return "";
  }
}

export function dropCode() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {}
}
