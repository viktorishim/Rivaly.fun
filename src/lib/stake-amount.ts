// A stake as it's typed ("1.50") and as it's counted (150 cents). Read digit
// by digit, never multiplied: 1.15 * 100 is 114.99999999999999 in JavaScript.

const MAX_WHOLE_DIGITS = 7;

/**
 * What the stake box keeps of whatever was typed or pasted: digits and one
 * decimal point, two places at most. Many phones offer a comma for the point,
 * so a comma counts as one unless it's clearly grouping thousands ("1,500").
 */
export function cleanStake(raw: string): string {
  const s = raw.replace(/[^\d.,]/g, "");
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  let point = -1;
  if (lastDot >= 0 && lastComma >= 0) point = Math.max(lastDot, lastComma);
  else if (lastDot >= 0) point = s.indexOf(".");
  else if (lastComma >= 0 && !/^\d{1,3}(,\d{3})+$/.test(s)) point = s.indexOf(",");

  const digits = (part: string) => part.replace(/\D/g, "");
  const whole = digits(point < 0 ? s : s.slice(0, point))
    .replace(/^0+(?=\d)/, "")
    .slice(0, MAX_WHOLE_DIGITS);
  if (point < 0) return whole;
  return `${whole || "0"}.${digits(s.slice(point + 1)).slice(0, 2)}`;
}

/** The typed amount in whole cents; 0 while nothing is typed. */
export function stakeToCents(typed: string): number {
  const [whole = "", places = ""] = cleanStake(typed).split(".");
  return Number(whole || 0) * 100 + Number(places.padEnd(2, "0"));
}

/** Cents as the stake box writes them: "10", "1.50". */
export function centsToStake(cents: number): string {
  const whole = Math.floor(cents / 100);
  const places = cents % 100;
  return places === 0 ? String(whole) : `${whole}.${String(places).padStart(2, "0")}`;
}
