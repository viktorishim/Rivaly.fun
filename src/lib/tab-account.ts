// Every tab on one address shares one sign-in, but a tab keeps showing whoever
// it was opened as. This decides when a tab has fallen behind and must load again.

/** Written when a tab settles on an account, so the others hear about it. */
export const TAB_ACCOUNT_KEY = "rvl-tab-account";

/** The same change isn't loaded for twice within this time, whatever the server answers. */
export const RELOAD_GAP_MS = 30_000;

export type LastReload = { change: string; at: number } | null;

const name = (id: string | null) => id ?? "out";

/** The change to load again for, or null when this tab is right (or has just tried). */
export function tabChange(shown: string | null, signedIn: string | null, last: LastReload, now: number): string | null {
  if (shown === signedIn) return null;
  const change = `${name(shown)}>${name(signedIn)}`;
  return last?.change === change && now - last.at < RELOAD_GAP_MS ? null : change;
}

export function readLastReload(raw: string | null): LastReload {
  if (!raw) return null;
  const cut = raw.lastIndexOf("|");
  const at = Number(raw.slice(cut + 1));
  return cut > 0 && Number.isFinite(at) ? { change: raw.slice(0, cut), at } : null;
}

export const writeLastReload = (change: string, now: number) => `${change}|${now}`;

// This tab's own sign-in or sign-out: it moves to the new account by itself.
let changingHere = 0;

/** Call when this tab starts changing account; call what it returns when it's done. */
export function accountChangingHere(): () => void {
  changingHere++;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    changingHere--;
  };
}

export const isAccountChangingHere = () => changingHere > 0;
