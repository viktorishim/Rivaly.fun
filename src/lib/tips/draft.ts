// A tip on Elysium: the sender's wallet signs one message naming the person's
// wallet, the tip and Rivaly's fee, and Rivaly's relayer submits it through
// RivalyTips and pays the gas. Nobody, Rivaly included, can change any of the
// three or send it twice.
//
//   draftTip()       reads the chain once and fixes everything the user signs
//   tipMessages()    the EIP-712 messages for the user's wallet (1 or 2)
//   encodeTipCall()  the RivalyTips call carrying those signatures
//   signTipDraft()   browser side: checks the draft is what was on screen, then signs
//
// No database and no secrets here: safe in the browser, tested against a local chain.

import { encodeFunctionData, getAddress, parseSignature, type Address, type Hex, type PublicClient, type TypedDataDefinition } from "viem";
import { rivalyTipsAbi } from "../chain/abi.ts";
import { centsToUnits, type ChainConfig } from "../chain/config.ts";
import { destinationProblem, SendError } from "../chain/sends.ts";
import { draftFromJson, randomPermitNonce, SIGNATURE_TTL_SECONDS, usdcCents, usdcPermitIfNeeded, type UsdcPermitDraft } from "../chain/stakes.ts";
import { tipTypedData, usdcPermitTypedData } from "../chain/typed-data.ts";
import { tipAmountProblem, tipArrivesCents, tipFeeCents } from "./money.ts";

export interface TipDraft {
  chainId: number;
  /** The RivalyTips contract. */
  tips: Address;
  token: Address;
  owner: Address;
  to: Address;
  /** What the other person gets. With the fee, it is what the sender typed and pays. */
  amountCents: number;
  feeCents: number;
  nonce: bigint;
  deadline: bigint;
  /** Present when Permit2 can't move this wallet's USDC yet (nothing staked or sent before). */
  usdcPermit: UsdcPermitDraft | null;
}

export async function draftTip(reader: PublicClient, cfg: ChainConfig & { tips: Address }, owner: Address, to: Address, paidCents: number, nowSeconds = Math.floor(Date.now() / 1000)): Promise<TipDraft> {
  if (destinationProblem(cfg, owner, to) !== null) throw new SendError("They can't receive tips yet.");
  const problem = tipAmountProblem(paidCents, await usdcCents(reader, cfg, owner));
  if (problem) throw new SendError(problem);
  const deadline = BigInt(nowSeconds + SIGNATURE_TTL_SECONDS);
  return {
    chainId: cfg.chain.id,
    tips: cfg.tips,
    token: cfg.usdc,
    owner,
    to: getAddress(to),
    amountCents: tipArrivesCents(paidCents),
    feeCents: tipFeeCents(paidCents),
    nonce: randomPermitNonce(),
    deadline,
    usdcPermit: await usdcPermitIfNeeded(reader, cfg, owner, centsToUnits(paidCents), deadline),
  };
}

export function tipMessages(d: TipDraft) {
  return {
    tip: tipTypedData(d.chainId, d.tips, { token: d.token, from: d.owner, to: d.to, amount: centsToUnits(d.amountCents), fee: centsToUnits(d.feeCents), nonce: d.nonce, deadline: d.deadline }),
    usdcPermit: d.usdcPermit ? usdcPermitTypedData(d.usdcPermit.domain, d.owner, d.usdcPermit.value, d.usdcPermit.nonce, d.usdcPermit.deadline) : null,
  };
}

export interface TipSignatures {
  tip: Hex;
  usdcPermit?: Hex | null;
}

export function encodeTipCall(d: TipDraft, sigs: TipSignatures): Hex {
  const tip = { from: d.owner, to: d.to, amount: centsToUnits(d.amountCents), fee: centsToUnits(d.feeCents), nonce: d.nonce, deadline: d.deadline };
  if (!d.usdcPermit) return encodeFunctionData({ abi: rivalyTipsAbi, functionName: "tip", args: [tip, sigs.tip] });
  if (!sigs.usdcPermit) throw new SendError("this tip needs the USDC permit signature");
  const p = parseSignature(sigs.usdcPermit);
  const v = p.v !== undefined ? Number(p.v) : 27 + (p.yParity ?? 0);
  return encodeFunctionData({ abi: rivalyTipsAbi, functionName: "tipWithUsdcPermit", args: [tip, sigs.tip, { value: d.usdcPermit.value, deadline: d.usdcPermit.deadline, v, r: p.r, s: p.s }] });
}

/** A draft as JSON (bigints travel as "123n", as stake drafts do). */
export const tipDraftToJson = (d: TipDraft): unknown => JSON.parse(JSON.stringify(d, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)));
export const tipDraftFromJson = (j: unknown): TipDraft => draftFromJson(j) as unknown as TipDraft;

/** The queue's name for a tip: its signed nonce, so one signature is never sent twice. */
export const tipKey = (wallet: Address, nonce: bigint) => `tip:${wallet.toLowerCase()}:${nonce.toString(16)}`;

/** Browser side: the wallet signs only the amount on screen, split as the screen says, from its own money. */
export async function signTipDraft(draftJson: unknown, expected: { paidCents: number; signer: string }, sign: (data: TypedDataDefinition) => Promise<Hex>): Promise<{ tip: Hex; usdcPermit: Hex | null }> {
  const d = tipDraftFromJson(draftJson);
  if (d.amountCents !== tipArrivesCents(expected.paidCents) || d.feeCents !== tipFeeCents(expected.paidCents) || String(d.owner).toLowerCase() !== expected.signer.toLowerCase()) {
    throw new SendError("the prepared tip doesn't match what was entered");
  }
  const m = tipMessages(d);
  const tip = await sign(m.tip as unknown as TypedDataDefinition);
  const usdcPermit = m.usdcPermit ? await sign(m.usdcPermit as TypedDataDefinition) : null;
  return { tip, usdcPermit };
}
