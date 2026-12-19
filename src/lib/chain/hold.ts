// Server-only. Putting one room's payout on hold: the wait after a posted
// result goes from 30 minutes to 24 hours, so the contract's owner has time to
// check it. A hold can't change a result or move money. Used by the Hold button
// in Admin and by the one under each result alert in Telegram.

import { encodeFunctionData } from "viem";
import { rivalyRoomsAbi } from "./abi.ts";
import type { ChainConfig } from "./config.ts";
import { settleJob, type QueueDeps } from "./queue.ts";
import { payoutStatus } from "./payout-status.ts";
import { liveKey } from "./rooms.ts";
import { chainRoomId } from "./stakes.ts";

export type HoldResult = { ok: true; payableAt: number; already: boolean } | { ok: false; error: string };

export async function holdRoom(deps: QueueDeps, cfg: ChainConfig, roomUuid: string, nowSeconds: number, timeoutMs = 20_000): Promise<HoldResult> {
  if (!deps.signers.guardian) return { ok: false, error: "The server has no guardian key, so it can't hold payouts." };
  const before = await payoutStatus(deps.reader, cfg.rooms, roomUuid, nowSeconds);
  if (!before) return { ok: false, error: "This room isn't on the contract." };
  if (before.outcome === null) return { ok: false, error: "No result has been posted yet, so there's nothing to hold." };
  if (before.settled) return { ok: false, error: "Too late: the payout is already fixed and can't be held." };
  if (before.held) return { ok: true, payableAt: before.payableAt, already: true };
  if (!before.canHold) return { ok: false, error: "Too late: a payout can only be held in the 30 minutes after its result is posted." };

  // Someone may hold a room again after the owner released it, inside the same
  // 30 minutes: that's a new job, so a hold that already went through is skipped.
  let key = await liveKey(deps, `hold:${roomUuid}`);
  if ((await deps.store.byKey(key))?.status === "confirmed") key = await liveKey(deps, `hold:${roomUuid}:${before.payableAt}:${Math.floor(nowSeconds / 60)}`);
  const row = await settleJob(
    deps,
    {
      key,
      role: "guardian",
      kind: "hold_result",
      to: cfg.rooms,
      data: encodeFunctionData({ abi: rivalyRoomsAbi, functionName: "holdResult", args: [chainRoomId(roomUuid)] }),
      ref: { room: roomUuid },
    },
    timeoutMs,
  );
  const after = await payoutStatus(deps.reader, cfg.rooms, roomUuid, nowSeconds);
  if (after?.held) return { ok: true, payableAt: after.payableAt, already: false };
  if (row.status === "queued" || row.status === "sent") return { ok: false, error: "The hold was sent but hasn't been confirmed yet. Check again in a few seconds." };
  return { ok: false, error: `The contract refused the hold${row.last_error ? ` (${row.last_error.slice(0, 120)})` : ""}.` };
}
