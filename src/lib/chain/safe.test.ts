import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData, getAddress, parseAbi, type Address, type Hex } from "viem";
import { rivalyRoomsAbi } from "./abi.ts";
import { buildCall, decodeProposal, describeCall, encodeProposal, proposalProblem, roomUuid, type OwnerAction, type SafeState } from "./safe.ts";
import { chainRoomId } from "./stakes.ts";

const a = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "a")}`);
const s: SafeState = {
  chainId: 99_901,
  rooms: a(1),
  usdc: a(2),
  safe: a(3),
  owners: [a(4), a(5), a(6)],
  threshold: 2,
  nonce: BigInt(7),
  keys: { relayer: a(7), resolver: a(8), guardian: a(9) },
  treasury: a(3),
  caps: { minStakeCents: 100, maxStakeCents: 10_000, maxPoolCents: 200_000, maxTotalHeldCents: 2_000_000 },
  stakesPaused: false,
  resultsPaused: false,
};
const ROOM = "0f8fad5b-d9cb-469f-a165-70867728950e";
const proposal = (to: Address, data: Hex) => ({ to, data, chainId: s.chainId, safe: s.safe, nonce: s.nonce, signatures: [] });

test("every action is described from its own call", () => {
  const cases: [OwnerAction, RegExp][] = [
    [{ kind: "correct", roomId: ROOM, outcome: "yes" }, /result to YES/],
    [{ kind: "correct", roomId: ROOM, outcome: "void" }, /to a refund/],
    [{ kind: "release", roomId: ROOM }, /Release/],
    [{ kind: "stakes", on: false }, /Stop new stakes/],
    [{ kind: "stakes", on: true }, /Allow new stakes/],
    [{ kind: "results", on: false }, /Stop new results/],
    [{ kind: "results", on: true }, /Allow new results/],
    [{ kind: "caps", maxStakeCents: 5_000, maxPoolCents: 20_000, maxTotalHeldCents: 50_000 }, /limits/],
    [{ kind: "key", role: "resolver", address: a(20) }, /resolver key/],
    [{ kind: "owner", remove: a(5), add: a(21) }, /Replace an owner/],
    [{ kind: "send", to: a(22), cents: 1_234 }, /\$12\.34/],
  ];
  for (const [action, title] of cases) {
    const call = buildCall(s, action);
    assert.match(describeCall(s, call)!.title, title);
    assert.equal(proposalProblem(s, proposal(call.to, call.data)), null);
  }
  assert.equal(roomUuid(chainRoomId(ROOM)), ROOM);
});

test("anything else in a link is refused", () => {
  const rooms = (functionName: string, args: unknown[]) => encodeFunctionData({ abi: rivalyRoomsAbi, functionName, args } as never);
  const bad: [Address, Hex][] = [
    [s.rooms, rooms("transferOwnership", [a(30)])],
    [s.rooms, rooms("setTreasury", [a(30)])],
    [s.rooms, "0x"],
    [s.safe, encodeFunctionData({ abi: parseAbi(["function changeThreshold(uint256)"]), args: [BigInt(1)] })],
    [s.safe, encodeFunctionData({ abi: parseAbi(["function enableModule(address)"]), args: [a(30)] })],
    [s.usdc, encodeFunctionData({ abi: parseAbi(["function approve(address,uint256)"]), args: [a(30), BigInt(1)] })],
    [a(30), buildCall(s, { kind: "stakes", on: false }).data],
    // Extra bytes after a known call would hide from the description.
    [s.rooms, `${buildCall(s, { kind: "release", roomId: ROOM }).data}00`],
  ];
  for (const [to, data] of bad) assert.match(proposalProblem(s, proposal(to, data))!, /doesn't allow/);
  const ok = buildCall(s, { kind: "stakes", on: false });
  const p = proposal(ok.to, ok.data);
  assert.match(proposalProblem(s, { ...p, safe: a(30) })!, /Don't sign/);
  assert.match(proposalProblem(s, { ...p, chainId: 99_801 })!, /other network/);
  assert.match(proposalProblem(s, { ...p, nonce: BigInt(6) })!, /used up/);
  assert.match(proposalProblem(s, { ...p, nonce: BigInt(8) })!, /Another approval/);
});

test("bad input never becomes an approval", () => {
  const no = (action: OwnerAction, why: RegExp) => assert.throws(() => buildCall(s, action), why);
  no({ kind: "key", role: "guardian", address: s.owners[0] }, /can't be/);
  no({ kind: "key", role: "guardian", address: s.keys.relayer }, /already one/);
  no({ kind: "key", role: "guardian", address: "0x0000000000000000000000000000000000000000" }, /valid/);
  no({ kind: "owner", remove: a(4), add: s.keys.resolver }, /server key/);
  no({ kind: "owner", remove: a(4), add: a(5) }, /already an owner/);
  no({ kind: "owner", remove: a(40), add: a(41) }, /isn't an owner/);
  no({ kind: "send", to: s.rooms, cents: 100 }, /couldn't be used/);
  no({ kind: "send", to: a(22), cents: NaN }, /above \$0/);
  no({ kind: "caps", maxStakeCents: NaN, maxPoolCents: 1, maxTotalHeldCents: 1 }, /above \$0/);
  no({ kind: "caps", maxStakeCents: 10_000, maxPoolCents: 15_000, maxTotalHeldCents: 50_000 }, /twice/);
});

test("links survive the trip, and broken ones are refused", () => {
  const call = buildCall(s, { kind: "stakes", on: false });
  const p = { ...proposal(call.to, call.data), signatures: ["0xabcd" as Hex] };
  assert.deepEqual(decodeProposal(encodeProposal(p)), p);
  for (const junk of ["", "#a=", "hello", encodeProposal(p).slice(0, -9), btoa("{}"), btoa("[1,2,3]")]) assert.equal(decodeProposal(junk), null);
});
