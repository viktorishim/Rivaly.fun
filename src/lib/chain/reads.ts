// Reads that have to work on both versions of RivalyRooms. The testnet contract
// is the first version: it has no holds and no pause for results, and its
// positions don't store when they were staked. Mainnet runs the newer one, and
// there a read that fails is always an error, never a "no".

import { BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError, type Address, type Hex, type PublicClient } from "viem";
import { rivalyRoomsAbi } from "./abi.ts";
import { elysiumTestnet } from "./config.ts";

/** Whether the contract itself said it has no such function (not a connection problem). */
function refusedByContract(e: unknown): boolean {
  return e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError || x instanceof ContractFunctionZeroDataError) !== null;
}

/** A yes/no the first version can't answer. On testnet, a contract without it means "no". */
async function flag(reader: PublicClient, read: () => Promise<boolean>): Promise<boolean> {
  try {
    return await read();
  } catch (e) {
    if (reader.chain?.id === elysiumTestnet.id && refusedByContract(e)) return false;
    throw e;
  }
}

/** Whether posting results is stopped on the contract. */
export const readResultsPaused = (reader: PublicClient, rooms: Address): Promise<boolean> =>
  flag(reader, () => reader.readContract({ address: rooms, abi: rivalyRoomsAbi, functionName: "resultsPaused" }));

/** Whether a room's payout is on hold (`id` as the contract knows it). */
export const readHeld = (reader: PublicClient, rooms: Address, id: Hex): Promise<boolean> =>
  flag(reader, () => reader.readContract({ address: rooms, abi: rivalyRoomsAbi, functionName: "isHeld", args: [id] }));

/**
 * position() without its last field, stakedAt, which the first version doesn't
 * have. The four fields before it are the same in both, so this reads either.
 */
export const positionAbi = [
  {
    type: "function",
    name: "position",
    stateMutability: "view",
    inputs: [
      { name: "roomId", type: "bytes32" },
      { name: "staker", type: "address" },
    ],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "side", type: "uint8" },
          { name: "status", type: "uint8" },
          { name: "seq", type: "uint32" },
          { name: "amountCents", type: "uint64" },
        ],
      },
    ],
  },
] as const;
