// Elysium stakes: what a stake is made of, from the room's terms to the
// contract call the relayer sends. Used by the stake actions (app/rooms) and
// the recovery pass; no database here, so it's tested against a local chain.
//
//   draftStake()       reads the chain once and fixes everything the user signs
//   stakeMessages()    the EIP-712 messages for the user's wallet (1 or 2)
//   encodeStakeCall()  the RivalyRooms call carrying those signatures
//   readPosition()     what the contract holds for a staker, after it lands

import {
  encodeFunctionData,
  domainSeparator,
  parseSignature,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { rivalyRoomsAbi, testUsdcAbi } from "./abi.ts";
import { centsToUnits, PERMIT2_ADDRESS, UNITS_PER_CENT, type ChainConfig } from "./config.ts";
import { positionAbi } from "./reads.ts";
import {
  SIDE_NO,
  SIDE_YES,
  stakeTypedData,
  usdcPermitTypedData,
  type Permit2Transfer,
  type StakeTerms,
  type TokenDomain,
} from "./typed-data.ts";

/** Same as the Solana rooms: a room nobody resolves can be voided 14 days after kick-off. */
export const ROOM_EXPIRY_SECONDS = 14 * 86_400;
/** RivalyRooms limits (SPEC §2): checked here so a bad room never reaches the chain. */
export const MAX_LOCK_AHEAD_SECONDS = 180 * 86_400;
export const MAX_TOTAL_FEE_BPS = 600;
/** How long a signed stake stays valid: long enough for a slow confirm, short enough to be useless later. */
export const SIGNATURE_TTL_SECONDS = 10 * 60;

const MAX_UINT256 = (BigInt(1) << BigInt(256)) - BigInt(1);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class StakeError extends Error {}

/** A room's id on chain: its uuid's 16 bytes, left-aligned in a bytes32. */
export function chainRoomId(roomUuid: string): Hex {
  if (!UUID.test(roomUuid)) throw new StakeError("bad room id");
  return `0x${roomUuid.replace(/-/g, "").toLowerCase()}${"0".repeat(32)}`;
}

/** Permit2 nonces are unordered: any unused 256-bit number. */
export function randomPermitNonce(): bigint {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return BigInt(`0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`);
}

/** Everything a stake signs, fixed at prepare time and stored with the intent. */
export interface StakeDraft {
  chainId: number;
  rooms: Address;
  staker: Address;
  terms: StakeTerms;
  transfer: Permit2Transfer;
  /** Present on a user's first stake: the one-time permit letting Permit2 move their USDC. */
  usdcPermit: UsdcPermitDraft | null;
}

export interface RoomTerms {
  roomUuid: string;
  side: "yes" | "no";
  amountCents: number;
  host: Address;
  rivalyBps: number;
  hostBps: number;
  lockAt: number;
  expiresAt: number;
}

/** Checks a room's terms against the contract's own rules; null if they're fine. */
export function termsProblem(t: RoomTerms, nowSeconds: number): string | null {
  if (!Number.isInteger(t.amountCents) || t.amountCents < 100) return "stake below $1";
  if (t.rivalyBps < 0 || t.hostBps < 0 || t.rivalyBps + t.hostBps > MAX_TOTAL_FEE_BPS) return "fees above the contract's ceiling";
  if (t.lockAt <= nowSeconds) return "stakes are locked";
  if (t.lockAt > nowSeconds + MAX_LOCK_AHEAD_SECONDS) return "kick-off is too far ahead";
  const window = t.expiresAt - t.lockAt;
  if (window < 86_400 || window > 21 * 86_400) return "expiry outside 1-21 days";
  return null;
}

/**
 * The token's EIP-712 domain. Tokens that report it (ERC-5267) are taken at
 * their word. Others, like the bridged USDC on Elysium mainnet, only publish
 * DOMAIN_SEPARATOR: the domain is rebuilt from name() and the usual versions,
 * and used only if it hashes to that separator, so a permit is never signed
 * against a guessed domain.
 */
export async function tokenDomain(reader: PublicClient, cfg: ChainConfig): Promise<TokenDomain> {
  try {
    const [, name, version, chainId, verifyingContract] = await reader.readContract({
      address: cfg.usdc,
      abi: testUsdcAbi,
      functionName: "eip712Domain",
    });
    return { name, version, chainId: Number(chainId), verifyingContract };
  } catch {
    const [name, separator] = await Promise.all([
      reader.readContract({ address: cfg.usdc, abi: testUsdcAbi, functionName: "name" }),
      reader.readContract({ address: cfg.usdc, abi: testUsdcAbi, functionName: "DOMAIN_SEPARATOR" }),
    ]);
    for (const version of ["1", "2"]) {
      const domain: TokenDomain = { name, version, chainId: cfg.chain.id, verifyingContract: cfg.usdc };
      if (domainSeparator({ domain }).toLowerCase() === separator.toLowerCase()) return domain;
    }
    throw new Error("usdc_domain_unknown");
  }
}

export type UsdcPermitDraft = { domain: TokenDomain; value: bigint; nonce: bigint; deadline: bigint };

/**
 * The one-time permit letting Permit2 move `owner`'s USDC, if Permit2 can't
 * already move `amount`; null when it can. Shared by stakes and sends.
 */
export async function usdcPermitIfNeeded(
  reader: PublicClient,
  cfg: ChainConfig,
  owner: Address,
  amount: bigint,
  deadline: bigint,
): Promise<UsdcPermitDraft | null> {
  const allowance = await reader.readContract({
    address: cfg.usdc,
    abi: testUsdcAbi,
    functionName: "allowance",
    args: [owner, PERMIT2_ADDRESS],
  });
  if (allowance >= amount) return null;
  const [domain, nonce] = await Promise.all([
    tokenDomain(reader, cfg),
    reader.readContract({ address: cfg.usdc, abi: testUsdcAbi, functionName: "nonces", args: [owner] }),
  ]);
  return { domain, value: MAX_UINT256, nonce, deadline };
}

/** Reads what it needs from the chain and fixes every value the user will sign. */
export async function draftStake(
  reader: PublicClient,
  cfg: ChainConfig,
  staker: Address,
  t: RoomTerms,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<StakeDraft> {
  const problem = termsProblem(t, nowSeconds);
  if (problem) throw new StakeError(problem);
  const amount = centsToUnits(t.amountCents);
  const deadline = BigInt(nowSeconds + SIGNATURE_TTL_SECONDS);

  const usdcPermit = await usdcPermitIfNeeded(reader, cfg, staker, amount, deadline);

  return {
    chainId: cfg.chain.id,
    rooms: cfg.rooms,
    staker,
    terms: {
      roomId: chainRoomId(t.roomUuid),
      side: t.side === "yes" ? SIDE_YES : SIDE_NO,
      amountCents: BigInt(t.amountCents),
      host: t.host,
      rivalyBps: t.rivalyBps,
      hostBps: t.hostBps,
      lockAt: t.lockAt,
      expiresAt: t.expiresAt,
    },
    transfer: { token: cfg.usdc, amount, nonce: randomPermitNonce(), deadline },
    usdcPermit,
  };
}

/** The messages the user's wallet signs: the stake, and on a first stake the USDC permit. */
export function stakeMessages(d: StakeDraft) {
  return {
    stake: stakeTypedData(d.chainId, d.rooms, d.transfer, d.terms),
    usdcPermit: d.usdcPermit
      ? usdcPermitTypedData(d.usdcPermit.domain, d.staker, d.usdcPermit.value, d.usdcPermit.nonce, d.usdcPermit.deadline)
      : null,
  };
}

export interface StakeSignatures {
  stake: Hex;
  usdcPermit?: Hex | null;
}

/** The RivalyRooms call the relayer sends for this stake. */
export function encodeStakeCall(d: StakeDraft, sigs: StakeSignatures): Hex {
  const s = {
    roomId: d.terms.roomId,
    side: d.terms.side,
    amountCents: d.terms.amountCents,
    host: d.terms.host,
    rivalyBps: d.terms.rivalyBps,
    hostBps: d.terms.hostBps,
    lockAt: d.terms.lockAt,
    expiresAt: d.terms.expiresAt,
  };
  const permit = {
    permitted: { token: d.transfer.token, amount: d.transfer.amount },
    nonce: d.transfer.nonce,
    deadline: d.transfer.deadline,
  };
  if (!d.usdcPermit) {
    return encodeFunctionData({ abi: rivalyRoomsAbi, functionName: "stake", args: [s, d.staker, permit, sigs.stake] });
  }
  if (!sigs.usdcPermit) throw new StakeError("first stake needs the USDC permit signature");
  const p = parseSignature(sigs.usdcPermit);
  const v = p.v !== undefined ? Number(p.v) : 27 + (p.yParity ?? 0);
  return encodeFunctionData({
    abi: rivalyRoomsAbi,
    functionName: "stakeWithUsdcPermit",
    args: [s, d.staker, permit, sigs.stake, { value: d.usdcPermit.value, deadline: d.usdcPermit.deadline, v, r: p.r, s: p.s }],
  });
}

/** Sends one stake straight back to its owner. The contract allows it only before kick-off. */
export function encodeRefundCall(roomUuid: string, staker: Address): Hex {
  return encodeFunctionData({ abi: rivalyRoomsAbi, functionName: "refundStake", args: [chainRoomId(roomUuid), staker] });
}

export type PositionStatus = "none" | "active" | "refunded" | "paid";
const STATUSES: PositionStatus[] = ["none", "active", "refunded", "paid"];

export async function readPosition(reader: PublicClient, cfg: ChainConfig, roomUuid: string, staker: Address) {
  const p = await reader.readContract({
    address: cfg.rooms,
    abi: positionAbi,
    functionName: "position",
    args: [chainRoomId(roomUuid), staker],
  });
  return {
    status: STATUSES[p.status] ?? "none",
    side: p.side === SIDE_YES ? ("yes" as const) : p.side === SIDE_NO ? ("no" as const) : null,
    amountCents: Number(p.amountCents),
  };
}

export async function usdcCents(reader: PublicClient, cfg: ChainConfig, owner: Address): Promise<number> {
  const units = await reader.readContract({ address: cfg.usdc, abi: testUsdcAbi, functionName: "balanceOf", args: [owner] });
  return Number(units / UNITS_PER_CENT);
}

// ── Storing a draft with its intent (JSON has no bigint) ─────────────────

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

export function draftToJson(d: StakeDraft): Json {
  return JSON.parse(JSON.stringify(d, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)));
}

export function draftFromJson(j: unknown): StakeDraft {
  return JSON.parse(JSON.stringify(j), (_k, v) => (typeof v === "string" && /^\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v));
}
