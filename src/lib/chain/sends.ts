// Elysium withdrawals: the user's wallet signs a send, Rivaly's relayer submits
// it through RivalyTransfers and pays the gas. The signature
// binds the destination, the amount and a one-time nonce, so nobody, Rivaly
// included, can send the money anywhere else or send it twice.
//
//   draftSend()       reads the chain once and fixes everything the user signs
//   sendMessages()    the EIP-712 messages for the user's wallet (1 or 2)
//   encodeSendCall()  the RivalyTransfers call carrying those signatures
//   signSendDraft()   browser side: checks the draft is what the user typed, then signs
//
// No database and no secrets here: safe in the browser, tested against a local chain.

import { encodeFunctionData, getAddress, isAddress, parseSignature, type Address, type Hex, type PublicClient, type TypedDataDefinition } from "viem";
import { rivalyTransfersAbi } from "./abi.ts";
import { centsToUnits, PERMIT2_ADDRESS, type ChainConfig } from "./config.ts";
import { sendTypedData, usdcPermitTypedData, type Permit2Transfer } from "./typed-data.ts";
import { draftFromJson, randomPermitNonce, SIGNATURE_TTL_SECONDS, usdcCents, usdcPermitIfNeeded, type UsdcPermitDraft } from "./stakes.ts";

export class SendError extends Error {}

export interface SendDraft {
  chainId: number;
  transfers: Address;
  owner: Address;
  to: Address;
  amountCents: number;
  transfer: Permit2Transfer;
  /** Present when Permit2 can't move this wallet's USDC yet (no stake or send before). */
  usdcPermit: UsdcPermitDraft | null;
}

/** Why money can't go to `to`, or null. The contract refuses the same addresses. */
export function destinationProblem(cfg: ChainConfig, owner: Address, to: string): string | null {
  if (!isAddress(to, { strict: false })) return "That isn't an Elysium address (0x…).";
  const t = to.toLowerCase();
  const is = (a: string) => t === a.toLowerCase();
  if (is("0x0000000000000000000000000000000000000000")) return "That isn't an Elysium address (0x…).";
  if (is(owner)) return "That's this wallet's own address.";
  if (is(cfg.rooms) || is(cfg.transfers) || is(cfg.usdc) || (cfg.tips && is(cfg.tips)) || is(PERMIT2_ADDRESS)) {
    return "That's a Rivaly contract, not a wallet — money sent there would be lost.";
  }
  return null;
}

/** Reads what it needs from the chain and fixes every value the user will sign. */
export async function draftSend(
  reader: PublicClient,
  cfg: ChainConfig,
  owner: Address,
  to: string,
  amountCents: number,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<SendDraft> {
  const problem = destinationProblem(cfg, owner, to);
  if (problem) throw new SendError(problem);
  if (!Number.isInteger(amountCents) || amountCents < 1) throw new SendError("Enter an amount.");
  const balance = await usdcCents(reader, cfg, owner);
  if (amountCents > balance) throw new SendError("That's more than this wallet holds.");

  const amount = centsToUnits(amountCents);
  const deadline = BigInt(nowSeconds + SIGNATURE_TTL_SECONDS);
  return {
    chainId: cfg.chain.id,
    transfers: cfg.transfers,
    owner,
    to: getAddress(to),
    amountCents,
    transfer: { token: cfg.usdc, amount, nonce: randomPermitNonce(), deadline },
    usdcPermit: await usdcPermitIfNeeded(reader, cfg, owner, amount, deadline),
  };
}

/** The messages the user's wallet signs: the send, and if needed the USDC permit. */
export function sendMessages(d: SendDraft) {
  return {
    send: sendTypedData(d.chainId, d.transfers, d.transfer, d.to),
    usdcPermit: d.usdcPermit
      ? usdcPermitTypedData(d.usdcPermit.domain, d.owner, d.usdcPermit.value, d.usdcPermit.nonce, d.usdcPermit.deadline)
      : null,
  };
}

/** The queue's name for a withdrawal: its signed nonce, so one signature is never sent twice. */
export const withdrawKey = (wallet: Address, nonce: bigint) => `withdraw:${wallet.toLowerCase()}:${nonce.toString(16)}`;

export interface SendSignatures {
  send: Hex;
  usdcPermit?: Hex | null;
}

/** The RivalyTransfers call the relayer sends for this withdrawal. */
export function encodeSendCall(d: SendDraft, sigs: SendSignatures): Hex {
  const permit = {
    permitted: { token: d.transfer.token, amount: d.transfer.amount },
    nonce: d.transfer.nonce,
    deadline: d.transfer.deadline,
  };
  if (!d.usdcPermit) {
    return encodeFunctionData({ abi: rivalyTransfersAbi, functionName: "send", args: [permit, d.owner, d.to, sigs.send] });
  }
  if (!sigs.usdcPermit) throw new SendError("this send needs the USDC permit signature");
  const p = parseSignature(sigs.usdcPermit);
  const v = p.v !== undefined ? Number(p.v) : 27 + (p.yParity ?? 0);
  return encodeFunctionData({
    abi: rivalyTransfersAbi,
    functionName: "sendWithUsdcPermit",
    args: [permit, d.owner, d.to, sigs.send, { value: d.usdcPermit.value, deadline: d.usdcPermit.deadline, v, r: p.r, s: p.s }],
  });
}

/** A draft as JSON for the browser (bigints travel as "123n", as stake drafts do). */
export function sendDraftToJson(d: SendDraft): unknown {
  return JSON.parse(JSON.stringify(d, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)));
}

/** Reads a draft back from JSON. */
export function sendDraftFromJson(j: unknown): SendDraft {
  return draftFromJson(j) as unknown as SendDraft;
}

export interface ExpectedSend {
  to: string;
  amountCents: number;
  /** The address of the wallet about to sign. */
  signer: string;
}

/**
 * Browser side: the wallet signs only if the prepared send goes to the address
 * the user typed, for the amount they typed, from their own wallet.
 */
export async function signSendDraft(
  draftJson: unknown,
  expected: ExpectedSend,
  sign: (data: TypedDataDefinition) => Promise<Hex>,
): Promise<{ send: Hex; usdcPermit: Hex | null }> {
  const d = sendDraftFromJson(draftJson);
  if (
    String(d.to).toLowerCase() !== expected.to.toLowerCase() ||
    Number(d.amountCents) !== expected.amountCents ||
    BigInt(d.transfer.amount) !== centsToUnits(expected.amountCents) ||
    String(d.owner).toLowerCase() !== expected.signer.toLowerCase()
  ) {
    throw new SendError("the prepared withdrawal doesn't match what was entered");
  }
  const m = sendMessages(d);
  const send = await sign(m.send as TypedDataDefinition);
  const usdcPermit = m.usdcPermit ? await sign(m.usdcPermit as TypedDataDefinition) : null;
  return { send, usdcPermit };
}
