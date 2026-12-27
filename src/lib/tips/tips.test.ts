import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeFunctionData, encodeAbiParameters, encodePacked, hashTypedData, keccak256, toHex, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { rivalyTipsAbi } from "../chain/abi.ts";
import { PERMIT2_ADDRESS } from "../chain/config.ts";
import { encodeTipCall, signTipDraft, tipDraftFromJson, tipDraftToJson, tipMessages, type TipDraft } from "./draft.ts";
import { TIP_MAX_CENTS, tipAmountProblem, tipArrivesCents, tipFeeCents, tipMoney } from "./money.ts";

// A throwaway key for signing in tests only.
const account = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const draft: TipDraft = {
  chainId: 99_801,
  tips: "0x3f6791151148e4F689AB0D0d30ea831536a895Bd",
  token: "0x65ec50a48Eb82731E3B677A84352f5BE5849A482",
  owner: account.address,
  to: "0x7DDF05D9CEA1C484f77055c7190029dD6F7160B5",
  amountCents: 490,
  feeCents: 10,
  nonce: BigInt(123_456_789),
  deadline: BigInt(1_798_000_000),
  usdcPermit: null,
};

describe("tip amounts", () => {
  it("takes 2% out of what is paid, rounded down to the cent", () => {
    assert.deepEqual([100, 149, 150, 500, 1234, 10_000].map(tipFeeCents), [2, 2, 3, 10, 24, 200]);
    assert.deepEqual([100, 149, 500, 10_000].map(tipArrivesCents), [98, 147, 490, 9_800]);
    for (let c = 100; c <= TIP_MAX_CENTS; c++) assert.ok(tipArrivesCents(c) + tipFeeCents(c) === c && tipFeeCents(c) * 100 <= tipArrivesCents(c) * 5, String(c));
  });
  it("lets the whole balance be sent, and no more", () => {
    assert.equal(tipAmountProblem(500, 500), null);
    assert.ok(tipAmountProblem(500, 499));
  });
  it("refuses amounts outside the limits, or that aren't whole cents", () => {
    for (const bad of [0, 99, -500, 100.5, NaN, Infinity, TIP_MAX_CENTS + 1]) assert.ok(tipAmountProblem(bad, null), String(bad));
    assert.equal(tipAmountProblem(TIP_MAX_CENTS, null), null);
  });
  it("writes money plainly", () => assert.deepEqual([500, 550, 10].map(tipMoney), ["$5", "$5.50", "$0.10"]));
});

describe("tip signature", () => {
  it("hashes exactly as RivalyTips and Permit2 do", () => {
    const src = readFileSync(new URL("../../../contracts/src/RivalyTips.sol", import.meta.url), "utf8");
    const witnessType = src.match(/TIP_WITNESS_TYPE =\s*"([^"]+)"/)![1];
    const tipType = src.match(/TIP_TYPEHASH = keccak256\("([^"]+)"\)/)![1];
    const hash = (s: string) => keccak256(toHex(s));
    const word = (types: string[], values: unknown[]) => keccak256(encodeAbiParameters(types.map((type) => ({ type })), values));
    const units = (cents: number) => BigInt(cents) * BigInt(10_000);
    const domain = word(["bytes32", "bytes32", "uint256", "address"], [hash("EIP712Domain(string name,uint256 chainId,address verifyingContract)"), hash("Permit2"), BigInt(draft.chainId), PERMIT2_ADDRESS]);
    const paid = [units(490), units(10)].map((amount) => word(["bytes32", "address", "uint256"], [hash("TokenPermissions(address token,uint256 amount)"), draft.token, amount]));
    const witness = word(["bytes32", "address", "address", "uint256", "uint256"], [hash(tipType), draft.owner, draft.to, units(490), units(10)]);
    const struct = word(
      ["bytes32", "bytes32", "address", "uint256", "uint256", "bytes32"],
      [hash(`PermitBatchWitnessTransferFrom(TokenPermissions[] permitted,address spender,uint256 nonce,uint256 deadline,${witnessType}`), keccak256(encodePacked(["bytes32", "bytes32"], [paid[0], paid[1]])), draft.tips, draft.nonce, draft.deadline, witness],
    );
    assert.equal(hashTypedData(tipMessages(draft).tip), keccak256(encodePacked(["string", "bytes32", "bytes32"], ["\x19\x01", domain, struct])));
  });

  it("changes with the person, the tip and the fee", () => {
    const base = hashTypedData(tipMessages(draft).tip);
    for (const other of [{ to: draft.tips as Address }, { owner: draft.tips as Address }, { amountCents: 491 }, { feeCents: 9 }, { chainId: 99_901 }, { nonce: BigInt(1) }]) assert.notEqual(hashTypedData(tipMessages({ ...draft, ...other }).tip), base, JSON.stringify(Object.keys(other)));
  });

  it("survives the trip to the browser, and the call carries what was signed", async () => {
    const back = tipDraftFromJson(JSON.parse(JSON.stringify(tipDraftToJson(draft))));
    assert.deepEqual(back, draft);
    const sigs = await signTipDraft(tipDraftToJson(draft), { paidCents: 500, signer: account.address }, (d) => account.signTypedData(d));
    const call = decodeFunctionData({ abi: rivalyTipsAbi, data: encodeTipCall(back, sigs) });
    assert.equal(call.functionName, "tip");
    assert.deepEqual(call.args[0], { from: draft.owner, to: draft.to, amount: BigInt(4_900_000), fee: BigInt(100_000), nonce: draft.nonce, deadline: draft.deadline });
  });

  it("the browser never signs a different amount, fee or wallet", async () => {
    let asked = 0;
    const sign = async () => (asked++, "0x" as const);
    const mine = { paidCents: 500, signer: account.address };
    await assert.rejects(signTipDraft(tipDraftToJson({ ...draft, amountCents: 5000 }), mine, sign));
    await assert.rejects(signTipDraft(tipDraftToJson({ ...draft, feeCents: 25 }), mine, sign));
    await assert.rejects(signTipDraft(tipDraftToJson(draft), { ...mine, signer: draft.to }, sign));
    assert.equal(asked, 0);
  });
});
