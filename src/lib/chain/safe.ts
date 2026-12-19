// Owner actions on RivalyRooms, approved by the owners of the Safe that owns
// it (Admin → Approvals). Runs in the browser: no keys, no database.
//
//   1. One owner picks an action and signs it (EIP-712, no gas).
//   2. The signed proposal travels to the next owner inside a link.
//   3. The last owner needed sends it; the Safe checks every signature.
//
// A proposal from a link is never trusted: what it does is always worked out
// from its own calldata (describeCall), and only the actions listed here are
// accepted. Anything else, or any other contract, is refused.

import {
  decodeErrorResult,
  decodeFunctionData,
  encodeFunctionData,
  getAddress,
  hashTypedData,
  isAddress,
  parseAbi,
  parseSignature,
  recoverTypedDataAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { rivalyRoomsAbi } from "./abi.ts";
import { centsToUnits, UNITS_PER_CENT } from "./config.ts";
import { chainRoomId } from "./stakes.ts";

const ZERO: Address = "0x0000000000000000000000000000000000000000";
const SENTINEL: Address = "0x0000000000000000000000000000000000000001";
const N0 = BigInt(0);

export const safeAbi = parseAbi([
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function nonce() view returns (uint256)",
  "function VERSION() view returns (string)",
  "function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 nonce) view returns (bytes32)",
  "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool success)",
  "function swapOwner(address prevOwner, address oldOwner, address newOwner)",
]);
const usdcAbi = parseAbi(["function transfer(address to, uint256 amount) returns (bool)"]);

/** The contracts an approval may touch, and the chain they're on. */
export interface SafeContext {
  chainId: number;
  rooms: Address;
  usdc: Address;
  safe: Address;
}

export interface SafeState extends SafeContext {
  owners: readonly Address[];
  threshold: number;
  nonce: bigint;
  keys: { relayer: Address; resolver: Address; guardian: Address };
  treasury: Address;
  caps: { minStakeCents: number; maxStakeCents: number; maxPoolCents: number; maxTotalHeldCents: number };
  stakesPaused: boolean;
  resultsPaused: boolean;
}

export class SafeError extends Error {}

/** Reads who owns the contract and how it stands. Throws SafeError if its owner isn't a Safe. */
export async function readSafeState(reader: PublicClient, at: { chainId: number; rooms: Address; usdc: Address }): Promise<SafeState> {
  const room = <T>(functionName: string) => reader.readContract({ address: at.rooms, abi: rivalyRoomsAbi, functionName } as never) as Promise<T>;
  const safe = await room<Address>("owner");
  const of = <T>(functionName: string) => reader.readContract({ address: safe, abi: safeAbi, functionName } as never) as Promise<T>;
  const [relayer, resolver, guardian, treasury, caps, stakesPaused, resultsPaused] = await Promise.all([
    room<Address>("relayer"),
    room<Address>("resolver"),
    room<Address>("guardian"),
    room<Address>("treasury"),
    room<readonly [bigint, bigint, bigint, bigint]>("caps"),
    room<boolean>("stakesPaused"),
    room<boolean>("resultsPaused"),
  ]);
  const code = await reader.getCode({ address: safe });
  if (!code || code === "0x") throw new SafeError("The contract isn't owned by a Safe on this network.");
  const [owners, threshold, nonce, version] = await Promise.all([of<readonly Address[]>("getOwners"), of<bigint>("getThreshold"), of<bigint>("nonce"), of<string>("VERSION")]);
  if (!/^1\.[34]\./.test(version)) throw new SafeError(`This page doesn't support Safe ${version}.`);
  return {
    chainId: at.chainId,
    rooms: getAddress(at.rooms),
    usdc: getAddress(at.usdc),
    safe,
    owners,
    threshold: Number(threshold),
    nonce,
    keys: { relayer, resolver, guardian },
    treasury,
    caps: { minStakeCents: Number(caps[0]), maxStakeCents: Number(caps[1]), maxPoolCents: Number(caps[2]), maxTotalHeldCents: Number(caps[3]) },
    stakesPaused,
    resultsPaused,
  };
}

// ── Actions ──────────────────────────────────────────────────────────────

export type OwnerAction =
  | { kind: "correct"; roomId: string; outcome: "yes" | "no" | "void" }
  | { kind: "release"; roomId: string }
  | { kind: "stakes"; on: boolean }
  | { kind: "results"; on: boolean }
  | { kind: "caps"; maxStakeCents: number; maxPoolCents: number; maxTotalHeldCents: number }
  | { kind: "key"; role: "relayer" | "resolver" | "guardian"; address: string }
  | { kind: "owner"; remove: string; add: string }
  | { kind: "send"; to: string; cents: number };

export interface Call {
  to: Address;
  data: Hex;
}

const OUTCOMES = ["none", "yes", "no", "void"] as const;
const SET_KEY = { relayer: "setRelayer", resolver: "setResolver", guardian: "setGuardian" } as const;

function address(raw: string, what: string): Address {
  if (!isAddress(raw.trim()) || getAddress(raw.trim()) === ZERO) throw new SafeError(`${what} isn't a valid 0x address.`);
  return getAddress(raw.trim());
}

/** Turns a chosen action into the contract call, refusing what the contract would refuse anyway. */
export function buildCall(s: SafeState, a: OwnerAction): Call {
  const onRooms = (functionName: string, args: unknown[] = []): Call => ({
    to: s.rooms,
    data: encodeFunctionData({ abi: rivalyRoomsAbi, functionName, args } as never),
  });
  switch (a.kind) {
    case "correct":
      return onRooms("correctResult", [chainRoomId(a.roomId), OUTCOMES.indexOf(a.outcome)]);
    case "release":
      return onRooms("releaseHold", [chainRoomId(a.roomId)]);
    case "stakes":
      return onRooms(a.on ? "unpauseStakes" : "pauseStakes");
    case "results":
      return onRooms(a.on ? "unpauseResults" : "pauseResults");
    case "caps": {
      const whole = [a.maxStakeCents, a.maxPoolCents, a.maxTotalHeldCents].every((n) => Number.isSafeInteger(n) && n > 0);
      if (!whole) throw new SafeError("Every limit must be an amount above $0.");
      if (a.maxStakeCents < s.caps.minStakeCents) throw new SafeError("The stake limit is below the smallest stake.");
      if (a.maxPoolCents < a.maxStakeCents * 2) throw new SafeError("A room's limit must be at least twice the stake limit.");
      if (a.maxTotalHeldCents < a.maxPoolCents) throw new SafeError("The total limit must be at least one full room.");
      return onRooms("setCaps", [
        { minStakeCents: BigInt(s.caps.minStakeCents), maxStakeCents: BigInt(a.maxStakeCents), maxPoolCents: BigInt(a.maxPoolCents), maxTotalHeldCents: BigInt(a.maxTotalHeldCents) },
      ]);
    }
    case "key": {
      const to = address(a.address, "The new key's address");
      if (to === s.safe || s.owners.includes(to)) throw new SafeError("A server key can't be the Safe or one of its owners.");
      if (Object.values(s.keys).includes(to)) throw new SafeError("That address is already one of the server's keys.");
      return onRooms(SET_KEY[a.role], [to]);
    }
    case "owner": {
      const remove = address(a.remove, "The owner to replace");
      const add = address(a.add, "The new owner");
      const i = s.owners.indexOf(remove);
      if (i < 0) throw new SafeError("That address isn't an owner.");
      if (s.owners.includes(add)) throw new SafeError("The new address is already an owner.");
      if (add === s.safe || Object.values(s.keys).includes(add)) throw new SafeError("A server key can't be an owner.");
      return { to: s.safe, data: encodeFunctionData({ abi: safeAbi, functionName: "swapOwner", args: [i === 0 ? SENTINEL : s.owners[i - 1], remove, add] }) };
    }
    case "send": {
      const to = address(a.to, "The address to send to");
      if (to === s.rooms || to === s.usdc || to === s.safe) throw new SafeError("USDC sent there couldn't be used.");
      if (!Number.isSafeInteger(a.cents) || a.cents <= 0) throw new SafeError("The amount must be above $0.");
      return { to: s.usdc, data: encodeFunctionData({ abi: usdcAbi, functionName: "transfer", args: [to, centsToUnits(a.cents)] }) };
    }
  }
}

export interface Described {
  title: string;
  /** Full addresses and amounts to check, one per line. */
  lines: string[];
  /** The room it's about, if any. */
  roomId?: string;
}

const usd = (cents: bigint | number) => `$${(Number(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

/** The uuid behind an on-chain room id, or null if it isn't one of ours. */
export function roomUuid(id: Hex): string | null {
  const m = /^0x([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})0{32}$/i.exec(id);
  return m ? m.slice(1).join("-").toLowerCase() : null;
}

/** What a call does, in words, read from the call itself. Null = not something this page approves. */
export function describeCall(s: SafeContext, call: Call): Described | null {
  try {
    if (call.to === s.rooms) {
      const { functionName: f, args } = decodeFunctionData({ abi: rivalyRoomsAbi, data: call.data }) as { functionName: string; args?: readonly unknown[] };
      if (encodeFunctionData({ abi: rivalyRoomsAbi, functionName: f, args } as never) !== call.data.toLowerCase()) return null;
      if (f === "correctResult" || f === "releaseHold") {
        const roomId = roomUuid(args![0] as Hex);
        if (!roomId) return null;
        if (f === "releaseHold") return { title: "Release this room's payout", lines: ["The hold ends. Once 30 minutes have passed since the result was posted, the room pays out."], roomId };
        const to = OUTCOMES[args![1] as number];
        if (!to || to === "none") return null;
        return {
          title: to === "void" ? "Change this room's result to a refund" : `Change this room's result to ${to.toUpperCase()}`,
          lines: [to === "void" ? "Everyone gets their stake back." : `Everyone on ${to.toUpperCase()} wins.`, "A result can be corrected once only."],
          roomId,
        };
      }
      if (f === "pauseStakes") return { title: "Stop new stakes", lines: ["Payouts and refunds carry on."] };
      if (f === "unpauseStakes") return { title: "Allow new stakes again", lines: [] };
      if (f === "pauseResults") return { title: "Stop new results", lines: ["No room can get a result until this is undone."] };
      if (f === "unpauseResults") return { title: "Allow new results again", lines: ["Only once the key that posts results is safe."] };
      if (f === "setCaps") {
        const c = args![0] as { minStakeCents: bigint; maxStakeCents: bigint; maxPoolCents: bigint; maxTotalHeldCents: bigint };
        return {
          title: "Change the contract's limits",
          lines: [`Smallest stake ${usd(c.minStakeCents)}`, `Largest stake ${usd(c.maxStakeCents)}`, `Largest room ${usd(c.maxPoolCents)}`, `Everything together ${usd(c.maxTotalHeldCents)}`],
        };
      }
      const role = Object.entries(SET_KEY).find(([, fn]) => fn === f)?.[0];
      if (role) return { title: `Replace the server's ${role} key`, lines: [`New ${role}: ${args![0]}`] };
      return null;
    }
    if (call.to === s.safe) {
      const { functionName, args } = decodeFunctionData({ abi: safeAbi, data: call.data });
      if (functionName !== "swapOwner") return null;
      return { title: "Replace an owner", lines: [`Remove: ${args[1]}`, `Add: ${args[2]}`] };
    }
    if (call.to === s.usdc) {
      const { args } = decodeFunctionData({ abi: usdcAbi, data: call.data });
      const cents = args[1] / UNITS_PER_CENT;
      if (args[1] % UNITS_PER_CENT !== N0) return null;
      return { title: `Send ${usd(cents)} of Rivaly's USDC`, lines: [`To: ${args[0]}`, "This can't be undone."] };
    }
  } catch {
    // Not a call this page knows.
  }
  return null;
}

// ── Proposals ────────────────────────────────────────────────────────────

export interface Proposal extends Call {
  chainId: number;
  safe: Address;
  nonce: bigint;
  signatures: Hex[];
}

const SAFE_TX = [
  { name: "to", type: "address" },
  { name: "value", type: "uint256" },
  { name: "data", type: "bytes" },
  { name: "operation", type: "uint8" },
  { name: "safeTxGas", type: "uint256" },
  { name: "baseGas", type: "uint256" },
  { name: "gasPrice", type: "uint256" },
  { name: "gasToken", type: "address" },
  { name: "refundReceiver", type: "address" },
  { name: "nonce", type: "uint256" },
] as const;

/** What an owner's wallet signs. */
export function approvalMessage(p: Proposal) {
  return {
    domain: { chainId: p.chainId, verifyingContract: p.safe },
    types: { SafeTx: SAFE_TX },
    primaryType: "SafeTx",
    message: { to: p.to, value: N0, data: p.data, operation: 0, safeTxGas: N0, baseGas: N0, gasPrice: N0, gasToken: ZERO, refundReceiver: ZERO, nonce: p.nonce },
  } as const;
}

export const approvalHash = (p: Proposal): Hex => hashTypedData(approvalMessage(p));

/** Some wallets return v as 0 or 1; the Safe only reads 27 or 28. */
export function normalSignature(sig: Hex): Hex {
  const { r, s, yParity } = parseSignature(sig);
  return `0x${r.slice(2)}${s.slice(2)}${(27 + yParity).toString(16)}`;
}

/** The owners whose valid signatures a proposal carries. Anything else in it is ignored. */
export async function approvers(p: Proposal, owners: readonly Address[]): Promise<Map<Address, Hex>> {
  const out = new Map<Address, Hex>();
  for (const raw of p.signatures) {
    try {
      const signature = normalSignature(raw);
      const who = await recoverTypedDataAddress({ ...approvalMessage(p), signature });
      if (owners.includes(who)) out.set(who, signature);
    } catch {
      // Not a signature.
    }
  }
  return out;
}

/**
 * The signatures for execTransaction: exactly `threshold`, in owner order, the
 * sender's own approval counted from the fact that they're sending it.
 */
export function packSignatures(signed: Map<Address, Hex>, sender: Address, threshold: number): Hex {
  const others = [...signed].filter(([a]) => a !== sender).slice(0, threshold - 1);
  if (others.length < threshold - 1) throw new SafeError("Not enough owners have approved yet.");
  const all: [Address, string][] = [
    [sender, `${"0".repeat(24)}${sender.slice(2).toLowerCase()}${"0".repeat(64)}01`],
    ...others.map(([a, sig]): [Address, string] => [a, sig.slice(2)]),
  ];
  all.sort(([a], [b]) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1));
  return `0x${all.map(([, sig]) => sig).join("")}`;
}

export function executeArgs(p: Proposal, signatures: Hex) {
  return [p.to, N0, p.data, 0, N0, N0, N0, ZERO, ZERO, signatures] as const;
}

export function encodeProposal(p: Proposal): string {
  const json = JSON.stringify([p.chainId, p.safe, p.to, p.data, p.nonce.toString(), p.signatures]);
  return btoa(json).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Reads a proposal out of a link (or just its code). Null if it isn't one. */
export function decodeProposal(text: string): Proposal | null {
  try {
    const code = text.trim().split("#a=").pop()!;
    const v = JSON.parse(atob(code.replace(/-/g, "+").replace(/_/g, "/"))) as unknown[];
    const [chainId, safe, to, data, nonce, signatures] = v;
    const hex = (x: unknown): x is Hex => typeof x === "string" && /^0x([0-9a-f]{2})*$/i.test(x);
    if (!Number.isSafeInteger(chainId) || typeof safe !== "string" || !isAddress(safe) || typeof to !== "string" || !isAddress(to)) return null;
    if (!hex(data) || typeof nonce !== "string" || !/^\d{1,20}$/.test(nonce)) return null;
    if (!Array.isArray(signatures) || signatures.length > 20 || !signatures.every(hex)) return null;
    return { chainId: chainId as number, safe: getAddress(safe), to: getAddress(to), data: data.toLowerCase() as Hex, nonce: BigInt(nonce), signatures };
  } catch {
    return null;
  }
}

/** Why a proposal can't go ahead against the contract as it is now, or null. */
export function proposalProblem(s: SafeState, p: Proposal): string | null {
  if (p.chainId !== s.chainId) return "This approval is for the other network.";
  if (p.safe !== s.safe) return "This approval is for a Safe that doesn't own the contract. Don't sign it.";
  if (!describeCall(s, p)) return "This approval does something this page doesn't allow. Don't sign it.";
  if (p.nonce < s.nonce) return "This approval is used up: it already went through, or another one went first.";
  if (p.nonce > s.nonce) return "Another approval has to go through before this one.";
  return null;
}

const REASONS: Record<string, string> = {
  NoRoom: "That room isn't on the contract.",
  NotResolved: "No result has been posted for this room yet.",
  AlreadySettled: "Too late: this room's payout is already fixed.",
  WindowClosed: "Too late: the time to correct this result has passed.",
  AlreadyCorrected: "This room's result was already corrected once.",
  SameOutcome: "That's already the room's result.",
  TooEarly: "This room's match hasn't started, so it can only be refunded.",
  NotHeld: "This room isn't on hold.",
  KeysNotDistinct: "The server's keys and the owner must all be different.",
  CapOutOfBounds: "Those limits are outside what the contract allows.",
};

function revertData(e: unknown): Hex | null {
  for (let x = e as { data?: unknown; cause?: unknown } | undefined; x; x = x.cause as typeof x) {
    const d = typeof x.data === "object" && x.data ? (x.data as { data?: unknown }).data : x.data;
    if (typeof d === "string" && /^0x[0-9a-f]{8,}$/i.test(d)) return d as Hex;
  }
  return null;
}

/** Tries the action as the Safe without sending it: why it would fail, or null if it would work. */
export async function tryCall(reader: PublicClient, s: SafeContext, call: Call): Promise<string | null> {
  try {
    await reader.call({ account: s.safe, to: call.to, data: call.data });
    return null;
  } catch (e) {
    const data = revertData(e);
    if (data && call.to === s.rooms) {
      try {
        const { errorName } = decodeErrorResult({ abi: rivalyRoomsAbi, data });
        return REASONS[errorName] ?? `The contract refuses this (${errorName}).`;
      } catch {
        // Falls through to the general message.
      }
    }
    if (!data && !/revert/i.test(String((e as Error)?.message))) return "The chain can't be reached right now. Try again.";
    return call.to === s.usdc ? "The Safe doesn't hold that much USDC." : "The contract refuses this.";
  }
}
