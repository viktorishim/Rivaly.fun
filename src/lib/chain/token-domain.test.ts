// tokenDomain() for a token that only publishes DOMAIN_SEPARATOR, like the
// bridged USDC on Elysium mainnet: the figures below are that token's own.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { PublicClient } from "viem";
import { tokenDomain } from "./stakes.ts";
import type { ChainConfig } from "./config.ts";

const USDC = "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65";
const SEPARATOR = "0x5f9da285dfa4c5ff915ee616d8d598eab4f16d9cb1aa32dce5d700e3fbacd3a2";
const cfg = { chain: { id: 99_901 }, usdc: USDC } as unknown as ChainConfig;

function reader(name: string, separator: string) {
  return {
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === "eip712Domain") throw new Error("execution reverted");
      if (functionName === "name") return name;
      if (functionName === "DOMAIN_SEPARATOR") return separator;
      throw new Error(`unexpected ${functionName}`);
    },
  } as unknown as PublicClient;
}

describe("tokenDomain without eip712Domain()", () => {
  it("rebuilds the mainnet USDC domain from its name and separator", async () => {
    assert.deepEqual(await tokenDomain(reader("USDC", SEPARATOR), cfg), { name: "USDC", version: "1", chainId: 99_901, verifyingContract: USDC });
  });

  it("refuses to guess when nothing matches the separator", async () => {
    await assert.rejects(tokenDomain(reader("USD Coin", SEPARATOR), cfg), /usdc_domain_unknown/);
  });
});
