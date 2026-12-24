import { formatMoney } from "./mock-data.ts";

// A cap this high (over $10,000) isn't one anybody meets, so it isn't shown.
const NOT_WORTH_SHOWING_CENTS = 10_000_00;

/** The lowest of these limits; null when none of them limits anything in practice. */
export function lowestCap(...caps: (number | null | undefined)[]): number | null {
  const real = caps.filter((c): c is number => typeof c === "number" && c <= NOT_WORTH_SHOWING_CENTS);
  return real.length > 0 ? Math.min(...real) : null;
}

/** "$1–$100", or "From $1" when nothing limits the top. */
export function limitsLabel(l: { minCents: number; maxCents: number | null }): string {
  return l.maxCents === null ? `From ${formatMoney(l.minCents)}` : `${formatMoney(l.minCents)}–${formatMoney(l.maxCents)}`;
}
