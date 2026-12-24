import { sha256 } from "viem";

const LETTERS = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** A real Tron address, not just one that looks like it: its last four bytes check the rest, which catches typos. */
export function isTronAddress(v: unknown): v is string {
  if (typeof v !== "string" || !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(v)) return false;
  let n = BigInt(0);
  for (const c of v) n = n * BigInt(58) + BigInt(LETTERS.indexOf(c));
  const hex = n.toString(16).padStart(50, "0");
  if (hex.length !== 50 || !hex.startsWith("41")) return false;
  return sha256(sha256(`0x${hex.slice(0, 42)}`)).slice(2, 10) === hex.slice(42);
}
