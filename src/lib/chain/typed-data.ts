// The messages a user's wallet signs (EIP-712). Users never send a transaction:
// they sign one of these and Rivaly's relayer submits it (SPEC §7).
//
//   Stake    Permit2 "transfer with witness", bound to one room, side, amount and terms
//   Send     Permit2 "transfer with witness", bound to one destination (gasless withdraw)
//   Tip      Permit2 "batch transfer with witness", bound to one person, the tip and the fee
//   Permit   the token's own EIP-2612 permit letting Permit2 move USDC (once, first stake)
//
// The witness type strings must match RivalyRooms.STAKE_WITNESS_TYPE,
// RivalyTransfers.SEND_WITNESS_TYPE and RivalyTips.TIP_WITNESS_TYPE exactly; typed-data.test.ts checks the digests
// against the contracts' own construction. Pure: safe in the browser and on the server.

import type { Address, Hex } from "viem";
import { PERMIT2_ADDRESS } from "./config.ts";

export const SIDE_YES = 1;
export const SIDE_NO = 2;

export interface StakeTerms {
  roomId: Hex; // bytes32
  side: 1 | 2;
  amountCents: bigint;
  host: Address;
  rivalyBps: number;
  hostBps: number;
  lockAt: number; // unix seconds
  expiresAt: number; // unix seconds
}

export interface Permit2Transfer {
  token: Address;
  amount: bigint; // token base units
  nonce: bigint;
  deadline: bigint; // unix seconds
}

const TOKEN_PERMISSIONS = [
  { name: "token", type: "address" },
  { name: "amount", type: "uint256" },
] as const;

export const stakeTypes = {
  PermitWitnessTransferFrom: [
    { name: "permitted", type: "TokenPermissions" },
    { name: "spender", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "witness", type: "Stake" },
  ],
  TokenPermissions: TOKEN_PERMISSIONS,
  Stake: [
    { name: "roomId", type: "bytes32" },
    { name: "side", type: "uint8" },
    { name: "amountCents", type: "uint64" },
    { name: "host", type: "address" },
    { name: "rivalyBps", type: "uint16" },
    { name: "hostBps", type: "uint16" },
    { name: "lockAt", type: "uint40" },
    { name: "expiresAt", type: "uint40" },
  ],
} as const;

export const sendTypes = {
  PermitWitnessTransferFrom: [
    { name: "permitted", type: "TokenPermissions" },
    { name: "spender", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "witness", type: "Send" },
  ],
  TokenPermissions: TOKEN_PERMISSIONS,
  Send: [{ name: "to", type: "address" }],
} as const;

export const tipTypes = {
  PermitBatchWitnessTransferFrom: [
    { name: "permitted", type: "TokenPermissions[]" },
    { name: "spender", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "witness", type: "Tip" },
  ],
  TokenPermissions: TOKEN_PERMISSIONS,
  Tip: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "fee", type: "uint256" },
  ],
} as const;

export const permitTypes = {
  Permit: [
    { name: "owner", type: "address" },
    { name: "spender", type: "address" },
    { name: "value", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

function permit2Domain(chainId: number) {
  return { name: "Permit2", chainId, verifyingContract: PERMIT2_ADDRESS } as const;
}

/** What the user signs to stake. `spender` is the RivalyRooms contract. */
export function stakeTypedData(chainId: number, rooms: Address, transfer: Permit2Transfer, terms: StakeTerms) {
  return {
    domain: permit2Domain(chainId),
    types: stakeTypes,
    primaryType: "PermitWitnessTransferFrom",
    message: {
      permitted: { token: transfer.token, amount: transfer.amount },
      spender: rooms,
      nonce: transfer.nonce,
      deadline: transfer.deadline,
      witness: {
        roomId: terms.roomId,
        side: terms.side,
        amountCents: terms.amountCents,
        host: terms.host,
        rivalyBps: terms.rivalyBps,
        hostBps: terms.hostBps,
        lockAt: terms.lockAt,
        expiresAt: terms.expiresAt,
      },
    },
  } as const;
}

/** What the user signs to send USDC (withdraw). `spender` is RivalyTransfers. */
export function sendTypedData(chainId: number, transfers: Address, transfer: Permit2Transfer, to: Address) {
  return {
    domain: permit2Domain(chainId),
    types: sendTypes,
    primaryType: "PermitWitnessTransferFrom",
    message: {
      permitted: { token: transfer.token, amount: transfer.amount },
      spender: transfers,
      nonce: transfer.nonce,
      deadline: transfer.deadline,
      witness: { to },
    },
  } as const;
}

/** What the user signs to tip someone. `spender` is RivalyTips. */
export function tipTypedData(chainId: number, tips: Address, t: { token: Address; from: Address; to: Address; amount: bigint; fee: bigint; nonce: bigint; deadline: bigint }) {
  return {
    domain: permit2Domain(chainId),
    types: tipTypes,
    primaryType: "PermitBatchWitnessTransferFrom",
    message: {
      permitted: [
        { token: t.token, amount: t.amount },
        { token: t.token, amount: t.fee },
      ],
      spender: tips,
      nonce: t.nonce,
      deadline: t.deadline,
      witness: { from: t.from, to: t.to, amount: t.amount, fee: t.fee },
    },
  } as const;
}

/** The token's EIP-712 domain: what eip712Domain() reports, or what DOMAIN_SEPARATOR proves. */
export interface TokenDomain {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Address;
}

/** The one-time permit letting Permit2 move the user's USDC. */
export function usdcPermitTypedData(
  token: TokenDomain,
  owner: Address,
  value: bigint,
  nonce: bigint,
  deadline: bigint,
) {
  return {
    domain: token,
    types: permitTypes,
    primaryType: "Permit",
    message: { owner, spender: PERMIT2_ADDRESS, value, nonce, deadline },
  } as const;
}
