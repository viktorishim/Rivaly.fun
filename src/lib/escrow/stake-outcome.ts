// What happened to a stake after it was sent. Losing the connection while a
// stake is on its way says nothing about whether it arrived, so the app asks
// before it lets anyone send another.

export type StakeOutcome =
  | { state: "done"; roomId: string; inviteCode: string | null; signature: string }
  /** Sent, and not settled either way yet. */
  | { state: "pending" }
  /** The server never got it: the same signed stake can be sent again (it's only ever taken once). */
  | { state: "unsent" }
  | { state: "failed"; error: string };

export type Placed = { ok: true; roomId: string; inviteCode: string | null; signature: string } | { ok: false; error: string; pending?: boolean };

export const STILL_CHECKING = "We can’t confirm your stake yet. Don’t send it again. It’ll show in My Rooms if it went through.";

/** Plain words for how a stake intent failed (stake_intents.error holds either a sentence or a code). */
export function failedStakeMessage(error: string | null, kind: string, amountCents: number): string {
  const money = `$${(amountCents / 100).toFixed(2)}`;
  const code = error ?? "";
  if (/^(refunded:|refund_queued:)/.test(code)) return `That stake couldn’t be placed. Your ${money} is on its way back to your wallet.`;
  if (/^returned/.test(code)) return `That stake couldn’t be placed. Your ${money} is back in your wallet.`;
  if (code === "paid_by_settlement") {
    return kind === "create"
      ? `That room couldn’t be opened. Your ${money} will be returned to your wallet automatically.`
      : "Kick-off has passed, so your stake stays in the match and is paid out with it.";
  }
  if (code === "room_recorded") return "Your room is open. Find it in My Rooms.";
  // Our own sentences read well as they are; anything else is a code.
  if (/^[A-Z].* .*\.$/.test(code)) return code;
  return "Couldn’t place the stake. Nothing was taken. Try again.";
}

const WAITS_MS = [800, 1500, 2500, 4000];
const MAX_RESENDS = 2;

/**
 * Asks until there's an answer. `check` throws while there's no connection;
 * `resend` sends the same signed stake again, only when the server never got it.
 */
export async function followStake(o: {
  check: () => Promise<StakeOutcome>;
  resend: () => Promise<Placed>;
  wait: (ms: number) => Promise<void>;
  now: () => number;
  giveUpMs: number;
}): Promise<Placed> {
  const started = o.now();
  let resends = 0;
  for (let i = 0; o.now() - started < o.giveUpMs; i++) {
    await o.wait(WAITS_MS[Math.min(i, WAITS_MS.length - 1)]);
    let got: StakeOutcome;
    try {
      got = await o.check();
    } catch {
      continue;
    }
    if (got.state === "done") return { ok: true, roomId: got.roomId, inviteCode: got.inviteCode, signature: got.signature };
    if (got.state === "failed") return { ok: false, error: got.error };
    if (got.state === "unsent" && resends < MAX_RESENDS) {
      resends++;
      try {
        const res = await o.resend();
        if (res.ok || !res.pending) return res;
      } catch {
        // Lost again: the next check says whether it arrived.
      }
    }
  }
  return { ok: false, error: STILL_CHECKING, pending: true };
}
