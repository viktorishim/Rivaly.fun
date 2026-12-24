// The browser half of an Elysium stake: the user's wallet
// signs the stake the server prepared (prepareStake → draft). Before signing,
// the draft must say what the user picked (amount, side) and name the wallet
// that's signing, so the wallet never signs anything else. One signature for
// the stake, plus, on a wallet's very first stake, the one-time permission
// that lets Permit2 move its USDC. Nothing here sends anything or needs gas.
// Pure: no network, safe in the browser, tested against the real contracts in
// flow.anvil.test.ts.

import type { Hex, TypedDataDefinition } from "viem";
import { draftFromJson, stakeMessages, StakeError } from "./stakes.ts";

export type SignTypedData = (data: TypedDataDefinition) => Promise<Hex>;

export interface ExpectedStake {
  side: "yes" | "no";
  amountCents: number;
  /** The address of the wallet about to sign. */
  signer: string;
}

export async function signStakeDraft(draftJson: unknown, expected: ExpectedStake, sign: SignTypedData): Promise<{ stake: Hex; usdcPermit: Hex | null }> {
  const draft = draftFromJson(draftJson);
  const side = Number(draft.terms.side) === 1 ? "yes" : Number(draft.terms.side) === 2 ? "no" : null;
  if (
    side !== expected.side ||
    Number(draft.terms.amountCents) !== expected.amountCents ||
    String(draft.staker).toLowerCase() !== expected.signer.toLowerCase()
  ) {
    throw new StakeError("the prepared stake doesn't match what was picked");
  }
  const m = stakeMessages(draft);
  const stake = await sign(m.stake as TypedDataDefinition);
  const usdcPermit = m.usdcPermit ? await sign(m.usdcPermit as TypedDataDefinition) : null;
  return { stake, usdcPermit };
}
