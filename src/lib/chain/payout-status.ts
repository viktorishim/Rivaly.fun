// Where a room's payout stands on RivalyRooms. Reads only, so Admin can use it
// on the server (the Hold button) and in the browser (Approvals).

import type { Address, PublicClient } from "viem";
import { rivalyRoomsAbi } from "./abi.ts";
import { readHeld } from "./reads.ts";
import { chainRoomId } from "./stakes.ts";

const OUTCOMES = [null, "yes", "no", "void"] as const;

/** How long after a result is posted a hold is still allowed (CORRECTION_WINDOW). */
export const HOLD_ALLOWED_SECONDS = 30 * 60;

export interface PayoutStatus {
  outcome: "yes" | "no" | "void" | null;
  settled: boolean;
  corrected: boolean;
  held: boolean;
  payableAt: number;
  /** Whether a hold would be accepted right now. */
  canHold: boolean;
}

/** Where a room's payout stands on the contract, or null if the room isn't on it. */
export async function payoutStatus(reader: PublicClient, rooms: Address, roomUuid: string, nowSeconds = Math.floor(Date.now() / 1000)): Promise<PayoutStatus | null> {
  const id = chainRoomId(roomUuid);
  const at = { address: rooms, abi: rivalyRoomsAbi, args: [id] } as const;
  const [room, held, payableAt] = await Promise.all([
    reader.readContract({ ...at, functionName: "room" }),
    readHeld(reader, rooms, id),
    reader.readContract({ ...at, functionName: "payableAt" }),
  ]);
  if (room.lockAt === 0) return null;
  const outcome = OUTCOMES[room.outcome] ?? null;
  return {
    outcome,
    settled: room.settled,
    corrected: room.corrected,
    held,
    payableAt: Number(payableAt),
    canHold: outcome !== null && !room.settled && !room.expiryVoid && !held && nowSeconds < Number(room.resolvedAt) + HOLD_ALLOWED_SECONDS,
  };
}
