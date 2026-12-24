// On phones, confirming with Google leaves the page and comes back. This keeps
// what was typed (address and amount, never a PIN) for that round trip, in
// this tab only, so the withdraw sheet can open again where it was.

const KEY = "rivaly-withdraw-resume";
const MAX_AGE_MS = 10 * 60 * 1000;

export interface WithdrawResume {
  to: string;
  amount: string;
  /** The network it's going to, when it isn't Elysium. */
  network: string | null;
  change: boolean;
}

export function saveWithdrawResume(r: WithdrawResume): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...r, at: Date.now() }));
  } catch {
    // Private mode or full storage: they type it again.
  }
}

export function clearWithdrawResume(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {}
}

export function readWithdrawResume(): WithdrawResume | null {
  try {
    const r = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as (WithdrawResume & { at: number }) | null;
    if (!r || typeof r.to !== "string" || typeof r.amount !== "string" || !(Date.now() - r.at < MAX_AGE_MS)) return null;
    return { to: r.to, amount: r.amount, network: typeof r.network === "string" ? r.network : null, change: r.change === true };
  } catch {
    return null;
  }
}
