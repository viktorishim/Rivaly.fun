// The shape of an access code: RIVALY-7KQ2-M9XD. No 0, O, 1, I or L, so it
// can be read out or copied by hand. 31^8 possible codes.

export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const CODE_EXAMPLE = "RIVALY-7KQ2-M9XD";

const CHAR = `[${CODE_ALPHABET}]`;
const IN_TEXT = new RegExp(`(?:^|[^A-Z0-9])RIVALY[\\s\\-\u2013\u2014]*(${CHAR}{4})[\\s\\-\u2013\u2014]*(${CHAR}{4})(?![A-Z0-9])`);
const BARE = new RegExp(`^(${CHAR}{4})(${CHAR}{4})$`);

/** A new code. `pick(n)` returns a random whole number below n (crypto's randomInt on the server). */
export function makeCode(pick: (n: number) => number): string {
  const four = () => Array.from({ length: 4 }, () => CODE_ALPHABET[pick(CODE_ALPHABET.length)]).join("");
  return `RIVALY-${four()}-${four()}`;
}

/**
 * The code in whatever was typed or pasted (lower case, spaces, no dashes, no
 * "RIVALY", a whole message or the link it came in), or null.
 */
export function readCode(text: string): string | null {
  const up = text.slice(0, 2000).toUpperCase();
  const m = IN_TEXT.exec(up) ?? BARE.exec(up.replace(/[\s\-\u2013\u2014]/g, ""));
  return m ? `RIVALY-${m[1]}-${m[2]}` : null;
}

/** The link that carries a code. After the #, so it never reaches a server log. */
export const codePath = (code: string) => `/beta#${code}`;

export type CodeState = "unused" | "used" | "cancelled" | "expired";
export function codeState(c: { used_at: string | null; cancelled_at: string | null; expires_at: string }, now: number): CodeState {
  if (c.used_at) return "used";
  if (c.cancelled_at) return "cancelled";
  return Date.parse(c.expires_at) <= now ? "expired" : "unused";
}
