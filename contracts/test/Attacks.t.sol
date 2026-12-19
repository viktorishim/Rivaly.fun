// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Base} from "./Base.t.sol";
import {RivalyRooms} from "../src/RivalyRooms.sol";

/// A 6-decimal token that calls back into the escrow whenever it moves money.
contract ReenteringToken is ERC20 {
    RivalyRooms public target;
    bytes public callData;

    constructor() ERC20("Evil", "EVIL") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function arm(RivalyRooms t, bytes calldata data) external {
        target = t;
        callData = data;
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (address(target) != address(0) && from == address(target)) {
            (bool ok, bytes memory ret) = address(target).call(callData);
            if (!ok) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
        }
    }
}

/// A 6-decimal token that skims 1% of every transfer.
contract SkimmingToken is ERC20 {
    constructor() ERC20("Skim", "SKIM") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 cut = value / 100;
            super._update(from, address(0xdead), cut);
            value -= cut;
        }
        super._update(from, to, value);
    }
}

/// The attack suite (plan §4): what a thief with one of Rivaly's keys, or a
/// hostile token, could try, and why each attempt fails.
contract AttacksTest is Base {
    bytes32 internal R = roomId(1);
    User internal alice;
    User internal bob;

    function setUp() public override {
        super.setUp();
        alice = user("alice", 1_000);
        bob = user("bob", 1_000);
    }

    // ── A stolen relayer key ─────────────────────────────────────────────

    function test_stolenRelayer_cannotStakeWithoutSignature() public {
        Signed memory st = signStake(alice, terms(R, 1, 1_000));
        // The thief signs with their own key but names Alice as the staker.
        (, uint256 thiefKey) = makeAddrAndKey("thief");
        User memory thiefAsAlice = User({addr: alice.addr, key: thiefKey});
        Signed memory forged = signStake(thiefAsAlice, terms(R, 1, 1_000));
        vm.prank(relayer);
        vm.expectRevert(bytes4(keccak256("InvalidSigner()")));
        rooms.stake(forged.s, alice.addr, forged.permit, forged.sig);
        st; // Alice's real signature is only usable for exactly what she signed.
    }

    function test_stolenRelayer_cannotRefundAfterKickoff() public {
        doStake(alice, R, 1, 1_000);
        doStake(bob, R, 2, 1_000);
        vm.warp(lockAt);
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.RefundAfterLock.selector);
        rooms.refundStake(R, bob.addr);
    }

    /// Emptying your own side just before kick-off would hand you the whole losing pool.
    function test_stolenRelayer_cannotClearRivalsOffOneSide() public {
        User memory carol = user("carol", 10_000);
        doStake(carol, R, 1, 1_000); // the thief's own stake
        doStake(alice, R, 1, 1_000);
        doStake(bob, R, 2, 2_000);
        vm.warp(lockAt - 1);
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.RefundWindowClosed.selector);
        rooms.refundStake(R, alice.addr);
        assertEq(rooms.room(R).yesCents, 2_000);
    }

    /// The mainnet caps, filled from one side: rivals can still join.
    function test_oneSidedFill_neverLocksRivalsOut() public {
        vm.prank(owner);
        rooms.setCaps(RivalyRooms.Caps({minStakeCents: 100, maxStakeCents: 10_000, maxPoolCents: 200_000, maxTotalHeldCents: 2_000_000}));
        for (uint256 i; i < 10; ++i) doStake(user(string.concat("sybil", vm.toString(i)), 1_000), R, 1, 10_000);
        User memory more = user("sybil-more", 1_000);
        Signed memory st = signStake(more, terms(R, 1, 100));
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.PoolCapReached.selector);
        rooms.stake(st.s, more.addr, st.permit, st.sig);
        doStake(bob, R, 2, 10_000);
        assertEq(rooms.room(R).noCents, 10_000);
    }

    function test_stolenRelayer_refundOnlyPaysTheStaker() public {
        doStake(alice, R, 1, 1_000);
        uint256 before = bal(alice.addr);
        vm.prank(relayer);
        rooms.refundStake(R, alice.addr);
        assertEq(bal(alice.addr), before + 1_000 * UNITS);
        assertEq(bal(relayer), 0);
    }

    function test_stolenRelayer_cannotResolveOrCorrect() public {
        doStake(alice, R, 1, 1_000);
        vm.warp(lockAt);
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.NotResolver.selector);
        rooms.resolve(R, RivalyRooms.Outcome.Yes);
    }

    // ── A stolen resolver key ────────────────────────────────────────────

    function test_stolenResolver_wrongResultIsCorrectedBeforeAnyonePaid() public {
        doStake(alice, R, 1, 1_000); // YES really won
        doStake(bob, R, 2, 1_000);
        vm.warp(lockAt);
        resolveAs(R, RivalyRooms.Outcome.No); // the thief's result
        // Nobody can be paid inside the window.
        vm.expectRevert(RivalyRooms.WindowOpen.selector);
        rooms.claim(R, bob.addr);
        vm.prank(owner);
        rooms.correctResult(R, RivalyRooms.Outcome.Yes);
        vm.prank(owner);
        rooms.setResolver(makeAddr("newResolver"));
        vm.warp(block.timestamp + 30 minutes);
        vm.expectRevert(RivalyRooms.NothingOwed.selector);
        rooms.claim(R, bob.addr);
        rooms.claim(R, alice.addr);
    }

    function test_stolenResolver_cannotStakeOrRefund() public {
        Signed memory st = signStake(alice, terms(R, 1, 1_000));
        vm.prank(resolver);
        vm.expectRevert(RivalyRooms.NotRelayer.selector);
        rooms.stake(st.s, alice.addr, st.permit, st.sig);
    }

    // ── A stolen owner key ───────────────────────────────────────────────

    function test_stolenOwner_cannotTakeStakes() public {
        doStake(alice, R, 1, 1_000);
        doStake(bob, R, 2, 1_000);
        // The only way out for the owner is stray money, and there is none.
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.NothingOwed.selector);
        rooms.sweepSurplus();
        // Pointing the treasury at itself doesn't touch stakes either.
        vm.prank(owner);
        rooms.setTreasury(owner);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.NothingOwed.selector);
        rooms.collectTreasury();
        assertEq(bal(address(rooms)), 2_000 * UNITS);
    }

    // ── Hostile tokens ───────────────────────────────────────────────────

    function test_reenteringToken_isStoppedByTheGuard() public {
        ReenteringToken evil = new ReenteringToken();
        RivalyRooms r = new RivalyRooms(IERC20(address(evil)), permit2, owner, relayer, resolver, guardian, treasury, appCaps());
        (address a, uint256 ak) = makeAddrAndKey("evilAlice");
        (address b, uint256 bk) = makeAddrAndKey("evilBob");
        evil.mint(a, 1e9);
        evil.mint(b, 1e9);
        vm.prank(a);
        evil.approve(PERMIT2_ADDR, type(uint256).max);
        vm.prank(b);
        evil.approve(PERMIT2_ADDR, type(uint256).max);

        _stakeOn(r, address(evil), User(a, ak), 1, 1_000);
        _stakeOn(r, address(evil), User(b, bk), 2, 1_000);
        vm.warp(lockAt);
        vm.prank(resolver);
        r.resolve(R, RivalyRooms.Outcome.Yes);
        vm.warp(block.timestamp + 30 minutes);

        // When the escrow pays Alice, the token tries to claim again mid-transfer.
        evil.arm(r, abi.encodeCall(RivalyRooms.claim, (R, a)));
        vm.expectRevert(ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector);
        r.claim(R, a);
        evil.arm(r, abi.encodeCall(RivalyRooms.claimHostFees, (host)));
        vm.expectRevert(ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector);
        r.claim(R, a);
        // Disarmed, she's paid exactly once.
        evil.arm(RivalyRooms(address(0)), "");
        r.claim(R, a);
        vm.expectRevert(RivalyRooms.NothingOwed.selector);
        r.claim(R, a);
    }

    function test_skimmingToken_stakeRefused() public {
        SkimmingToken skim = new SkimmingToken();
        RivalyRooms r = new RivalyRooms(IERC20(address(skim)), permit2, owner, relayer, resolver, guardian, treasury, appCaps());
        (address a, uint256 ak) = makeAddrAndKey("skimAlice");
        skim.mint(a, 1e9);
        vm.prank(a);
        skim.approve(PERMIT2_ADDR, type(uint256).max);
        Signed memory st = _signOn(r, address(skim), User(a, ak), 1, 1_000);
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.TransferShort.selector);
        r.stake(st.s, a, st.permit, st.sig);
    }

    // ── Griefing ─────────────────────────────────────────────────────────

    function test_strangerCannotPayAnyoneButTheStaker() public {
        doStake(alice, R, 1, 1_000);
        doStake(bob, R, 2, 1_000);
        vm.warp(lockAt);
        resolveAs(R, RivalyRooms.Outcome.Yes);
        vm.warp(block.timestamp + 30 minutes);
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        rooms.claim(R, alice.addr);
        assertEq(bal(stranger), 0);
        // pool 2000, profit 1000, fees 5% = 50, so Alice gets 1950.
        assertEq(bal(alice.addr), (1_000 * 100 - 1_000 + 1_950) * UNITS);
    }

    function test_strayMoneyDoesNotChangeAnyonesShare() public {
        doStake(alice, R, 1, 1_000);
        doStake(bob, R, 2, 1_000);
        usdc.mint(address(rooms), 123_456_789);
        vm.warp(lockAt);
        resolveAs(R, RivalyRooms.Outcome.Yes);
        vm.warp(block.timestamp + 30 minutes);
        assertEq(rooms.claim(R, alice.addr), 1_950);
        assertEq(rooms.surplus(), 123_456_789);
    }

    // ── Helpers for a second escrow on another token ─────────────────────

    function _signOn(RivalyRooms r, address token, User memory u, uint8 side, uint64 cents)
        internal
        returns (Signed memory out)
    {
        out.s = terms(R, side, cents);
        out.permit.permitted.token = token;
        out.permit.permitted.amount = uint256(cents) * UNITS;
        out.permit.nonce = nonceCounter++;
        out.permit.deadline = block.timestamp + 10 minutes;
        bytes32 witness = keccak256(
            abi.encode(
                r.STAKE_TYPEHASH(), out.s.roomId, out.s.side, out.s.amountCents, out.s.host, out.s.rivalyBps, out.s.hostBps,
                out.s.lockAt, out.s.expiresAt
            )
        );
        out.sig = signWitness(u.key, out.permit, address(r), witness, r.STAKE_WITNESS_TYPE());
    }

    function _stakeOn(RivalyRooms r, address token, User memory u, uint8 side, uint64 cents) internal {
        Signed memory st = _signOn(r, token, u, side, cents);
        vm.prank(relayer);
        r.stake(st.s, u.addr, st.permit, st.sig);
    }
}
