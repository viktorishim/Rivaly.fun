// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {RivalyRooms} from "../src/RivalyRooms.sol";
import {RivalyTransfers} from "../src/RivalyTransfers.sol";
import {TestUSDC} from "../src/TestUSDC.sol";
import {ISignatureTransfer} from "../src/interfaces/ISignatureTransfer.sol";
import {UsdcPermit} from "../src/interfaces/IUsdcPermit.sol";

/// Shared setup: Elysium testnet's chain id, the exact Permit2 bytecode deployed
/// on Elysium (test/fixtures/permit2.runtime.hex, read from chain 99801), Test USDC,
/// and helpers that sign stakes and sends the way a user's wallet does.
abstract contract Base is Test {
    address internal constant PERMIT2_ADDR = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    uint256 internal constant CHAIN_ID = 99_801;
    uint256 internal constant UNITS = 10_000; // USDC base units per cent

    bytes32 internal constant TOKEN_PERMISSIONS_TYPEHASH = keccak256("TokenPermissions(address token,uint256 amount)");
    string internal constant PERMIT_WITNESS_PREFIX =
        "PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline,";
    bytes32 internal constant EIP2612_TYPEHASH =
        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");

    ISignatureTransfer internal permit2 = ISignatureTransfer(PERMIT2_ADDR);
    TestUSDC internal usdc;
    RivalyRooms internal rooms;
    RivalyTransfers internal transfers;

    address internal owner = makeAddr("owner");
    address internal relayer = makeAddr("relayer");
    address internal resolver = makeAddr("resolver");
    address internal guardian = makeAddr("guardian");
    address internal treasury = makeAddr("treasury");
    address internal host;
    uint256 internal hostKey;

    uint256 internal nonceCounter = 1;
    uint40 internal lockAt;
    uint40 internal expiresAt;

    function setUp() public virtual {
        vm.chainId(CHAIN_ID);
        vm.warp(1_800_000_000);
        vm.etch(PERMIT2_ADDR, vm.parseBytes(vm.readFile("test/fixtures/permit2.runtime.hex")));

        usdc = new TestUSDC(address(this));
        rooms = new RivalyRooms(IERC20(address(usdc)), permit2, owner, relayer, resolver, guardian, treasury, appCaps());
        transfers = new RivalyTransfers(IERC20(address(usdc)), permit2, address(rooms));
        (host, hostKey) = makeAddrAndKey("host");
        lockAt = uint40(block.timestamp + 2 days);
        expiresAt = lockAt + 14 days;
    }

    /// The testnet caps from SPEC §3: the app's own limits.
    function appCaps() internal pure returns (RivalyRooms.Caps memory) {
        return RivalyRooms.Caps({
            minStakeCents: 100,
            maxStakeCents: 100_000_000,
            maxPoolCents: 10_000_000_000,
            maxTotalHeldCents: type(uint64).max
        });
    }

    // ── People ───────────────────────────────────────────────────────────

    struct User {
        address addr;
        uint256 key;
    }

    /// A user with `dollars` of USDC who has already given Permit2 its allowance.
    function user(string memory name, uint256 dollars) internal returns (User memory u) {
        (u.addr, u.key) = makeAddrAndKey(name);
        usdc.mint(u.addr, dollars * 100 * UNITS);
        vm.prank(u.addr);
        usdc.approve(PERMIT2_ADDR, type(uint256).max);
    }

    /// A user with USDC but no Permit2 allowance yet (first stake ever).
    function freshUser(string memory name, uint256 dollars) internal returns (User memory u) {
        (u.addr, u.key) = makeAddrAndKey(name);
        usdc.mint(u.addr, dollars * 100 * UNITS);
    }

    // ── Rooms and stakes ─────────────────────────────────────────────────

    function roomId(uint256 n) internal pure returns (bytes32) {
        return bytes32(uint256(keccak256(abi.encode("room", n))) << 128);
    }

    function terms(bytes32 id, uint8 side, uint64 cents) internal view returns (RivalyRooms.Stake memory) {
        return RivalyRooms.Stake({
            roomId: id,
            side: side,
            amountCents: cents,
            host: host,
            rivalyBps: 300,
            hostBps: 200,
            lockAt: lockAt,
            expiresAt: expiresAt
        });
    }

    struct Signed {
        RivalyRooms.Stake s;
        ISignatureTransfer.PermitTransferFrom permit;
        bytes sig;
    }

    function signStake(User memory u, RivalyRooms.Stake memory s) internal returns (Signed memory out) {
        return signStakeFor(u, s, address(rooms), nonceCounter++, block.timestamp + 10 minutes);
    }

    function signStakeFor(User memory u, RivalyRooms.Stake memory s, address spender, uint256 nonce, uint256 deadline)
        internal
        view
        returns (Signed memory out)
    {
        out.s = s;
        out.permit = ISignatureTransfer.PermitTransferFrom({
            permitted: ISignatureTransfer.TokenPermissions({token: address(usdc), amount: uint256(s.amountCents) * UNITS}),
            nonce: nonce,
            deadline: deadline
        });
        bytes32 witness = keccak256(
            abi.encode(
                rooms.STAKE_TYPEHASH(), s.roomId, s.side, s.amountCents, s.host, s.rivalyBps, s.hostBps, s.lockAt, s.expiresAt
            )
        );
        out.sig = signWitness(u.key, out.permit, spender, witness, rooms.STAKE_WITNESS_TYPE());
    }

    function signWitness(
        uint256 key,
        ISignatureTransfer.PermitTransferFrom memory permit,
        address spender,
        bytes32 witness,
        string memory witnessType
    ) internal view returns (bytes memory) {
        bytes32 typeHash = keccak256(abi.encodePacked(PERMIT_WITNESS_PREFIX, witnessType));
        bytes32 tokenPermissions =
            keccak256(abi.encode(TOKEN_PERMISSIONS_TYPEHASH, permit.permitted.token, permit.permitted.amount));
        bytes32 structHash = keccak256(abi.encode(typeHash, tokenPermissions, spender, permit.nonce, permit.deadline, witness));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", permit2.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 sg) = vm.sign(key, digest);
        return abi.encodePacked(r, sg, v);
    }

    function submit(User memory u, Signed memory st) internal {
        vm.prank(relayer);
        rooms.stake(st.s, u.addr, st.permit, st.sig);
    }

    function doStake(User memory u, bytes32 id, uint8 side, uint64 cents) internal {
        submit(u, signStake(u, terms(id, side, cents)));
    }

    function usdcPermit(User memory u, uint256 value, uint256 deadline) internal view returns (UsdcPermit memory p) {
        bytes32 structHash =
            keccak256(abi.encode(EIP2612_TYPEHASH, u.addr, PERMIT2_ADDR, value, usdc.nonces(u.addr), deadline));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
        (p.v, p.r, p.s) = vm.sign(u.key, digest);
        p.value = value;
        p.deadline = deadline;
    }

    // ── Results ──────────────────────────────────────────────────────────

    function resolveAs(bytes32 id, RivalyRooms.Outcome o) internal {
        vm.prank(resolver);
        rooms.resolve(id, o);
    }

    /// Kick-off, result, then past the correction window.
    function finish(bytes32 id, RivalyRooms.Outcome o) internal {
        vm.warp(lockAt);
        resolveAs(id, o);
        vm.warp(block.timestamp + rooms.CORRECTION_WINDOW());
    }

    function bal(address a) internal view returns (uint256) {
        return usdc.balanceOf(a);
    }
}
