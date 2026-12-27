import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  encodeAbiParameters,
  encodePacked,
  hashTypedData,
  keccak256,
  recoverTypedDataAddress,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { PERMIT2_ADDRESS, centsToUnits, readChainConfig } from "./config.ts";
import { sendTypedData, stakeTypedData, usdcPermitTypedData, type StakeTerms } from "./typed-data.ts";

// The witness type strings, read from the contracts themselves: if a contract's
// struct ever changes, these tests fail until typed-data.ts matches it.
const roomsSrc = fs.readFileSync(new URL("../../../contracts/src/RivalyRooms.sol", import.meta.url), "utf8");
const transfersSrc = fs.readFileSync(new URL("../../../contracts/src/RivalyTransfers.sol", import.meta.url), "utf8");
const constant = (src: string, name: string) => {
  const m = src.match(new RegExp(`${name} = "([^"]+)"`));
  assert.ok(m, `${name} in contract source`);
  return m[1];
};
const stakeStruct = roomsSrc.match(/STAKE_TYPEHASH = keccak256\(\s*"([^"]+)"/)![1];
const STAKE_WITNESS_TYPE = constant(roomsSrc, "STAKE_WITNESS_TYPE");
const SEND_WITNESS_TYPE = constant(transfersSrc, "SEND_WITNESS_TYPE");

const CHAIN = 99_801;
const USDC: Address = "0x65ec50a48Eb82731E3B677A84352f5BE5849A482";
const ROOMS: Address = "0xCc607Cc47946487255612F43E4d751eAFdcfC466";
const TRANSFERS: Address = "0x3f6791151148e4F689AB0D0d30ea831536a895Bd";
// A throwaway key for signing in tests only.
const account = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

// The contracts' own construction (RivalyRooms._pull via Permit2, test/Base.t.sol signWitness).
function permit2Digest(spender: Address, amount: bigint, nonce: bigint, deadline: bigint, witness: Hex, witnessType: string) {
  const domainSeparator = keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "address" }],
      [
        keccak256(toHex("EIP712Domain(string name,uint256 chainId,address verifyingContract)")),
        keccak256(toHex("Permit2")),
        BigInt(CHAIN),
        PERMIT2_ADDRESS,
      ],
    ),
  );
  const typeHash = keccak256(
    toHex(
      "PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline," + witnessType,
    ),
  );
  const tokenPermissions = keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "address" }, { type: "uint256" }],
      [keccak256(toHex("TokenPermissions(address token,uint256 amount)")), USDC, amount],
    ),
  );
  const structHash = keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes32" }],
      [typeHash, tokenPermissions, spender, nonce, deadline, witness],
    ),
  );
  return keccak256(encodePacked(["string", "bytes32", "bytes32"], ["\x19\x01", domainSeparator, structHash]));
}

const terms: StakeTerms = {
  roomId: keccak256(toHex("room-1")),
  side: 2,
  amountCents: BigInt(2500),
  host: "0xF8880F16C0d9cDBa01975C9aFaaC79D450F0e1E3",
  rivalyBps: 300,
  hostBps: 200,
  lockAt: 1_796_656_641,
  expiresAt: 1_796_743_041,
};
const transfer = { token: USDC, amount: centsToUnits(2500), nonce: BigInt(123_456_789), deadline: BigInt(1_796_700_000) };

describe("stake signature", () => {
  it("hashes exactly as RivalyRooms and Permit2 do", () => {
    const witness = keccak256(
      encodeAbiParameters(
        [
          { type: "bytes32" }, { type: "bytes32" }, { type: "uint8" }, { type: "uint64" }, { type: "address" },
          { type: "uint16" }, { type: "uint16" }, { type: "uint40" }, { type: "uint40" },
        ],
        [
          keccak256(toHex(stakeStruct)), terms.roomId, terms.side, terms.amountCents, terms.host,
          terms.rivalyBps, terms.hostBps, terms.lockAt, terms.expiresAt,
        ],
      ),
    );
    const expected = permit2Digest(ROOMS, transfer.amount, transfer.nonce, transfer.deadline, witness, STAKE_WITNESS_TYPE);
    assert.equal(hashTypedData(stakeTypedData(CHAIN, ROOMS, transfer, terms)), expected);
  });

  it("is bound to the room, side and amount", () => {
    const base = hashTypedData(stakeTypedData(CHAIN, ROOMS, transfer, terms));
    assert.notEqual(hashTypedData(stakeTypedData(CHAIN, ROOMS, transfer, { ...terms, side: 1 })), base);
    assert.notEqual(hashTypedData(stakeTypedData(CHAIN, ROOMS, transfer, { ...terms, amountCents: BigInt(2501) })), base);
    assert.notEqual(hashTypedData(stakeTypedData(CHAIN, ROOMS, transfer, { ...terms, roomId: keccak256(toHex("room-2")) })), base);
    assert.notEqual(hashTypedData(stakeTypedData(99_901, ROOMS, transfer, terms)), base, "another chain");
  });

  it("a wallet's signature recovers to that wallet", async () => {
    const data = stakeTypedData(CHAIN, ROOMS, transfer, terms);
    const signature = await account.signTypedData(data);
    assert.equal(await recoverTypedDataAddress({ ...data, signature }), account.address);
  });
});

describe("send (withdraw) signature", () => {
  it("hashes exactly as RivalyTransfers and Permit2 do", () => {
    const to: Address = "0x7DDF05D9CEA1C484f77055c7190029dD6F7160B5";
    const witness = keccak256(
      encodeAbiParameters([{ type: "bytes32" }, { type: "address" }], [keccak256(toHex("Send(address to)")), to]),
    );
    const expected = permit2Digest(TRANSFERS, transfer.amount, transfer.nonce, transfer.deadline, witness, SEND_WITNESS_TYPE);
    assert.equal(hashTypedData(sendTypedData(CHAIN, TRANSFERS, transfer, to)), expected);
  });
});

describe("USDC permit", () => {
  it("hashes as EIP-2612 with the token's own domain", () => {
    const token = { name: "Test USDC", version: "1", chainId: CHAIN, verifyingContract: USDC };
    const owner = account.address;
    const domainSeparator = keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "address" }],
        [
          keccak256(toHex("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)")),
          keccak256(toHex(token.name)),
          keccak256(toHex(token.version)),
          BigInt(CHAIN),
          USDC,
        ],
      ),
    );
    const structHash = keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }],
        [
          keccak256(toHex("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)")),
          owner, PERMIT2_ADDRESS, BigInt(2) ** BigInt(256) - BigInt(1), BigInt(0), BigInt(1_796_700_000),
        ],
      ),
    );
    const expected = keccak256(encodePacked(["string", "bytes32", "bytes32"], ["\x19\x01", domainSeparator, structHash]));
    assert.equal(hashTypedData(usdcPermitTypedData(token, owner, BigInt(2) ** BigInt(256) - BigInt(1), BigInt(0), BigInt(1_796_700_000))), expected);
  });
});

describe("chain settings", () => {
  const good = {
    ELYSIUM_CHAIN_ID: "99801",
    ELYSIUM_USDC: USDC,
    ELYSIUM_ROOMS: ROOMS,
    ELYSIUM_TRANSFERS: TRANSFERS,
  };

  it("reads a complete testnet config", () => {
    const c = readChainConfig(good);
    assert.ok(c);
    assert.equal(c.chain.id, 99_801);
    assert.equal(c.rooms, ROOMS);
    assert.equal(c.rpcUrl, "https://rpc-elysium-testnet.t.conduit.xyz");
  });

  it("fails closed on anything missing or wrong", () => {
    assert.equal(readChainConfig({ ...good, ELYSIUM_CHAIN_ID: "1" }), null, "unknown chain");
    assert.equal(readChainConfig({ ...good, ELYSIUM_ROOMS: undefined }), null, "missing address");
    assert.equal(readChainConfig({ ...good, ELYSIUM_ROOMS: "0x1234" }), null, "malformed address");
    assert.equal(readChainConfig({ ...good, ELYSIUM_TRANSFERS: ROOMS }), null, "same address twice");
    assert.equal(readChainConfig(good)?.tips ?? null, null, "tips are off until their contract is set");
    assert.ok(readChainConfig({ ...good, ELYSIUM_TIPS: "0x7DDF05D9CEA1C484f77055c7190029dD6F7160B5" })?.tips);
    assert.equal(readChainConfig({ ...good, ELYSIUM_TIPS: ROOMS }), null, "tips can't be the rooms contract");
    assert.equal(readChainConfig({ ...good, ELYSIUM_USDC: PERMIT2_ADDRESS }), null, "Permit2 as the token");
    assert.equal(readChainConfig({ ...good, ELYSIUM_RPC_URL: "http://insecure" }), null, "plain http");
  });

  it("converts cents to USDC units", () => {
    assert.equal(centsToUnits(1), BigInt(10_000));
    assert.equal(centsToUnits(100_000_000), BigInt(1_000_000_000_000));
    assert.throws(() => centsToUnits(-1));
  });
});
