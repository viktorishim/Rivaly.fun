// What the browser says about the connection. Safari and Firefox don't say, and count as normal.

export type ConnectionSpeed = "normal" | "slow" | "minimal";

interface NetworkInformation {
  saveData?: boolean;
  effectiveType?: string;
}

/** "minimal": Data Saver, or 2G. "slow": 3G. Both should only download what's on screen. */
export function speedOf(c: NetworkInformation | undefined): ConnectionSpeed {
  if (!c) return "normal";
  if (c.saveData || /2g/.test(c.effectiveType ?? "")) return "minimal";
  return c.effectiveType === "3g" ? "slow" : "normal";
}

export function connectionSpeed(): ConnectionSpeed {
  return typeof navigator === "undefined" ? "normal" : speedOf((navigator as Navigator & { connection?: NetworkInformation }).connection);
}
