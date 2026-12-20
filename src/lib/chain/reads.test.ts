import assert from "node:assert/strict";
import { test } from "node:test";
import { createPublicClient, custom, encodeAbiParameters, type Address, type Chain, type Hex, type PublicClient } from "viem";
import { elysium, elysiumTestnet } from "./config.ts";
import { positionAbi, readHeld, readResultsPaused } from "./reads.ts";

const ROOMS = "0xCc607Cc47946487255612F43E4d751eAFdcfC466" as Address;
const ID = `0x${"11".repeat(32)}` as Hex;

/** A chain whose every call answers the same way. */
const chain = (c: Chain, answer: () => Hex): PublicClient =>
  createPublicClient({ chain: c, transport: custom({ request: async () => answer() }, { retryCount: 0 }) }) as PublicClient;
const reverts = () => {
  throw Object.assign(new Error("execution reverted"), { code: 3, data: "0x" });
};
const offline = () => {
  throw new Error("fetch failed");
};
const bool = (v: boolean) => () => encodeAbiParameters([{ type: "bool" }], [v]);

test("the testnet contract has no holds or results pause: that reads as no", async () => {
  assert.equal(await readResultsPaused(chain(elysiumTestnet, reverts), ROOMS), false);
  assert.equal(await readHeld(chain(elysiumTestnet, reverts), ROOMS, ID), false);
});

test("on mainnet a refused read is an error, never a no", async () => {
  await assert.rejects(readResultsPaused(chain(elysium, reverts), ROOMS));
  await assert.rejects(readHeld(chain(elysium, reverts), ROOMS, ID));
});

test("a connection problem is an error on both networks", async () => {
  await assert.rejects(readResultsPaused(chain(elysiumTestnet, offline), ROOMS));
  await assert.rejects(readHeld(chain(elysium, offline), ROOMS, ID));
});

test("an answer is passed on as it is", async () => {
  for (const c of [elysium, elysiumTestnet]) {
    assert.equal(await readResultsPaused(chain(c, bool(true)), ROOMS), true);
    assert.equal(await readHeld(chain(c, bool(false)), ROOMS, ID), false);
  }
});

test("a position reads the same from either version of the contract", async () => {
  const first = [1, 1, 7, BigInt(500)] as const;
  const u = (type: "uint8" | "uint32" | "uint64" | "uint40") => ({ type });
  const old = encodeAbiParameters([u("uint8"), u("uint8"), u("uint32"), u("uint64")], first);
  const newer = encodeAbiParameters([u("uint8"), u("uint8"), u("uint32"), u("uint64"), u("uint40")], [...first, 1_797_710_400]);
  for (const data of [old, newer]) {
    const p = await chain(elysium, () => data).readContract({ address: ROOMS, abi: positionAbi, functionName: "position", args: [ID, ROOMS] });
    assert.deepEqual(p, { side: 1, status: 1, seq: 7, amountCents: BigInt(500) });
  }
});
