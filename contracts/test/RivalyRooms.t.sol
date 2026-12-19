// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Base} from "./Base.t.sol";
import {RivalyRooms} from "../src/RivalyRooms.sol";
import {ISignatureTransfer} from "../src/interfaces/ISignatureTransfer.sol";
import {UsdcPermit} from "../src/interfaces/IUsdcPermit.sol";

contract EighteenDecimals is ERC20 {
    constructor() ERC20("X", "X") {}
}

/// Every function of RivalyRooms, and every refusal (SPEC §6, §11).
contract RivalyRoomsTest is Base {
    bytes32 internal R = roomId(1);
    uint8 internal constant YES = 1;
    uint8 internal constant NO = 2;

    bytes4 internal constant INVALID_SIGNER = bytes4(keccak256("InvalidSigner()"));
    bytes4 internal constant INVALID_NONCE = bytes4(keccak256("InvalidNonce()"));
    bytes4 internal constant SIGNATURE_EXPIRED = bytes4(keccak256("SignatureExpired(uint256)"));

    User internal alice;
    User internal bob;
    User internal carol;
    User internal dave;

    function setUp() public override {
        super.setUp();
        alice = user("alice", 10_000);
        bob = user("bob", 10_000);
        carol = user("carol", 10_000);
        dave = user("dave", 10_000);
    }

    // ── Constructor ──────────────────────────────────────────────────────

    function test_constructor_setsEverything() public view {
        assertEq(address(rooms.USDC()), address(usdc));
        assertEq(address(rooms.PERMIT2()), PERMIT2_ADDR);
        assertEq(rooms.owner(), owner);
        assertEq(rooms.relayer(), relayer);
        assertEq(rooms.resolver(), resolver);
        assertEq(rooms.treasury(), treasury);
        (uint64 mn, uint64 mx, uint64 pool, uint256 total) = rooms.caps();
        assertEq(mn, 100);
        assertEq(mx, 100_000_000);
        assertEq(pool, 10_000_000_000);
        assertEq(total, type(uint64).max);
    }

    function test_constructor_refusesWrongToken() public {
        EighteenDecimals bad = new EighteenDecimals();
        vm.expectRevert(RivalyRooms.BadToken.selector);
        new RivalyRooms(IERC20(address(bad)), permit2, owner, relayer, resolver, guardian, treasury, appCaps());
        vm.expectRevert(RivalyRooms.BadToken.selector);
        new RivalyRooms(IERC20(makeAddr("nocode")), permit2, owner, relayer, resolver, guardian, treasury, appCaps());
    }

    function test_constructor_refusesPermit2WithoutCode() public {
        vm.expectRevert(RivalyRooms.BadAddress.selector);
        new RivalyRooms(IERC20(address(usdc)), ISignatureTransfer(makeAddr("x")), owner, relayer, resolver, guardian, treasury, appCaps());
    }

    function test_constructor_refusesSharedOrZeroKeys() public {
        vm.expectRevert(RivalyRooms.KeysNotDistinct.selector);
        new RivalyRooms(IERC20(address(usdc)), permit2, owner, relayer, relayer, guardian, treasury, appCaps());
        vm.expectRevert(RivalyRooms.KeysNotDistinct.selector);
        new RivalyRooms(IERC20(address(usdc)), permit2, owner, owner, resolver, guardian, treasury, appCaps());
        vm.expectRevert(RivalyRooms.KeysNotDistinct.selector);
        new RivalyRooms(IERC20(address(usdc)), permit2, owner, relayer, owner, guardian, treasury, appCaps());
        vm.expectRevert(RivalyRooms.BadAddress.selector);
        new RivalyRooms(IERC20(address(usdc)), permit2, owner, address(0), resolver, guardian, treasury, appCaps());
        vm.expectRevert(RivalyRooms.BadAddress.selector);
        new RivalyRooms(IERC20(address(usdc)), permit2, owner, relayer, address(0), guardian, treasury, appCaps());
        vm.expectRevert(RivalyRooms.BadAddress.selector);
        new RivalyRooms(IERC20(address(usdc)), permit2, owner, relayer, resolver, guardian, address(0), appCaps());
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableInvalidOwner.selector, address(0)));
        new RivalyRooms(IERC20(address(usdc)), permit2, address(0), relayer, resolver, guardian, treasury, appCaps());
    }

    function test_constructor_refusesBadCaps() public {
        RivalyRooms.Caps memory c = appCaps();
        c.minStakeCents = 99;
        vm.expectRevert(RivalyRooms.CapOutOfBounds.selector);
        new RivalyRooms(IERC20(address(usdc)), permit2, owner, relayer, resolver, guardian, treasury, c);
    }

    // ── Stakes ───────────────────────────────────────────────────────────

    function test_stake_firstStakeOpensRoom() public {
        Signed memory st = signStake(alice, terms(R, YES, 1_000));
        uint256 before = bal(alice.addr);

        vm.expectEmit(address(rooms));
        emit RivalyRooms.RoomOpened(R, host, 300, 200, lockAt, expiresAt);
        vm.expectEmit(address(rooms));
        emit RivalyRooms.Staked(R, alice.addr, YES, 1_000, 0);
        submit(alice, st);

        assertEq(bal(alice.addr), before - 1_000 * UNITS);
        assertEq(bal(address(rooms)), 1_000 * UNITS);
        assertEq(rooms.liabilitiesCents(), 1_000);
        RivalyRooms.RoomView memory v = rooms.room(R);
        assertEq(v.host, host);
        assertEq(v.rivalyBps, 300);
        assertEq(v.hostBps, 200);
        assertEq(v.lockAt, lockAt);
        assertEq(v.expiresAt, expiresAt);
        assertEq(v.yesCents, 1_000);
        assertEq(v.noCents, 0);
        assertEq(v.positionCount, 1);
        RivalyRooms.Position memory p = rooms.position(R, alice.addr);
        assertEq(p.side, YES);
        assertEq(uint8(p.status), uint8(RivalyRooms.Status.Active));
        assertEq(p.amountCents, 1_000);
        assertEq(p.seq, 0);
    }

    function test_stake_laterStakesMustMatchTerms() public {
        doStake(alice, R, YES, 1_000);
        doStake(bob, R, NO, 2_000);
        assertEq(rooms.room(R).noCents, 2_000);
        assertEq(rooms.position(R, bob.addr).seq, 1);

        RivalyRooms.Stake memory s = terms(R, NO, 500);
        s.host = carol.addr;
        _expectStakeRevert(carol, s, RivalyRooms.TermsMismatch.selector);
        s = terms(R, NO, 500);
        s.rivalyBps = 0;
        _expectStakeRevert(carol, s, RivalyRooms.TermsMismatch.selector);
        s = terms(R, NO, 500);
        s.hostBps = 100;
        _expectStakeRevert(carol, s, RivalyRooms.TermsMismatch.selector);
        s = terms(R, NO, 500);
        s.lockAt = lockAt + 1;
        _expectStakeRevert(carol, s, RivalyRooms.TermsMismatch.selector);
        s = terms(R, NO, 500);
        s.expiresAt = expiresAt - 1;
        _expectStakeRevert(carol, s, RivalyRooms.TermsMismatch.selector);
    }

    function test_stake_refusedAtAndAfterKickoff() public {
        doStake(alice, R, YES, 1_000);
        vm.warp(lockAt);
        _expectStakeRevert(bob, terms(R, NO, 1_000), RivalyRooms.RoomNotOpen.selector);
    }

    function test_stake_refusedOnceResolved() public {
        doStake(alice, R, YES, 1_000);
        resolveAs(R, RivalyRooms.Outcome.Void); // void before kick-off (postponed match)
        _expectStakeRevert(bob, terms(R, NO, 1_000), RivalyRooms.RoomNotOpen.selector);
    }

    function test_stake_refusesBadSide() public {
        _expectStakeRevert(alice, terms(R, 0, 1_000), RivalyRooms.BadSide.selector);
        _expectStakeRevert(alice, terms(R, 3, 1_000), RivalyRooms.BadSide.selector);
    }

    function test_stake_onePerPersonPerRoom() public {
        doStake(alice, R, YES, 1_000);
        _expectStakeRevert(alice, terms(R, NO, 1_000), RivalyRooms.AlreadyStaked.selector);
    }

    function test_stake_refusesOutOfRange() public {
        _expectStakeRevert(alice, terms(R, YES, 99), RivalyRooms.StakeOutOfRange.selector);
        _expectStakeRevert(alice, terms(R, YES, 100_000_001), RivalyRooms.StakeOutOfRange.selector);
        doStake(alice, R, YES, 100); // $1 is fine
    }

    function test_stake_oneMillionDollarCeiling() public {
        User memory whale = user("whale", 1_000_001);
        doStake(whale, R, YES, 100_000_000); // exactly $1m
        assertEq(rooms.room(R).yesCents, 100_000_000);
    }

    function test_stake_poolAndTotalCaps() public {
        vm.prank(owner);
        rooms.setCaps(RivalyRooms.Caps({minStakeCents: 100, maxStakeCents: 1_000, maxPoolCents: 2_000, maxTotalHeldCents: 2_500}));
        doStake(alice, R, YES, 1_000);
        // YES has its half: no more YES, but every rival still has room.
        _expectStakeRevert(bob, terms(R, YES, 100), RivalyRooms.PoolCapReached.selector);
        doStake(bob, R, NO, 500);
        _expectStakeRevert(carol, terms(R, NO, 600), RivalyRooms.PoolCapReached.selector);
        bytes32 r2 = roomId(2);
        doStake(carol, r2, YES, 1_000);
        _expectStakeRevert(dave, terms(r2, NO, 100), RivalyRooms.TotalCapReached.selector);
    }

    function test_stake_refusesWrongTokenOrAmount() public {
        Signed memory st = signStake(alice, terms(R, YES, 1_000));
        st.permit.permitted.token = address(0xBEEF);
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.WrongToken.selector);
        rooms.stake(st.s, alice.addr, st.permit, st.sig);

        st = signStake(alice, terms(R, YES, 1_000));
        st.permit.permitted.amount = 999 * UNITS;
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.WrongAmount.selector);
        rooms.stake(st.s, alice.addr, st.permit, st.sig);
    }

    function test_stake_onlyRelayer() public {
        Signed memory st = signStake(alice, terms(R, YES, 1_000));
        vm.prank(alice.addr);
        vm.expectRevert(RivalyRooms.NotRelayer.selector);
        rooms.stake(st.s, alice.addr, st.permit, st.sig);
    }

    function test_stake_pausedOnlyStopsNewStakes() public {
        doStake(alice, R, YES, 1_000);
        doStake(bob, R, NO, 1_000);
        vm.prank(owner);
        rooms.pauseStakes();
        _expectStakeRevert(carol, terms(R, NO, 1_000), RivalyRooms.StakesArePaused.selector);
        // Results, settlement and payouts carry on.
        finish(R, RivalyRooms.Outcome.Yes);
        rooms.claim(R, alice.addr);
        vm.prank(owner);
        rooms.unpauseStakes();
        lockAt = uint40(block.timestamp + 1 days);
        expiresAt = lockAt + 14 days;
        doStake(carol, roomId(2), NO, 1_000);
    }

    function test_stake_refusesZeroStaker() public {
        Signed memory st = signStake(alice, terms(R, YES, 1_000));
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.BadAddress.selector);
        rooms.stake(st.s, address(0), st.permit, st.sig);
    }

    function test_stake_feeCeiling() public {
        RivalyRooms.Stake memory s = terms(R, YES, 1_000);
        s.rivalyBps = 400;
        s.hostBps = 201;
        _expectStakeRevert(alice, s, RivalyRooms.FeeTooHigh.selector);
        s.hostBps = 200; // exactly 6%
        submit(alice, signStake(alice, s));
    }

    function test_stake_refusesBadTerms() public {
        RivalyRooms.Stake memory s = terms(R, YES, 1_000);
        s.host = address(0);
        _expectStakeRevert(alice, s, RivalyRooms.BadTerms.selector);
        s.host = address(rooms);
        _expectStakeRevert(alice, s, RivalyRooms.BadTerms.selector);

        s = terms(R, YES, 1_000);
        s.lockAt = uint40(block.timestamp);
        s.expiresAt = s.lockAt + 14 days;
        _expectStakeRevert(alice, s, RivalyRooms.BadTerms.selector);
        s.lockAt = uint40(block.timestamp + 180 days + 1);
        s.expiresAt = s.lockAt + 14 days;
        _expectStakeRevert(alice, s, RivalyRooms.BadTerms.selector);

        s = terms(R, YES, 1_000);
        s.expiresAt = lockAt + 1 days - 1;
        _expectStakeRevert(alice, s, RivalyRooms.BadTerms.selector);
        s.expiresAt = lockAt + 21 days + 1;
        _expectStakeRevert(alice, s, RivalyRooms.BadTerms.selector);

        // The edges themselves are allowed.
        s = terms(R, YES, 1_000);
        s.lockAt = uint40(block.timestamp + 180 days);
        s.expiresAt = s.lockAt + 21 days;
        submit(alice, signStake(alice, s));
        s = terms(roomId(2), YES, 1_000);
        s.expiresAt = lockAt + 1 days;
        submit(bob, signStake(bob, s));
    }

    function test_stake_signatureBindsEverything() public {
        Signed memory st = signStake(alice, terms(R, YES, 1_000));
        // Any single change to what she signed breaks the signature. Each case
        // starts from a fresh copy (memory structs are references in Solidity).
        for (uint256 i; i < 7; ++i) {
            RivalyRooms.Stake memory c = terms(R, YES, 1_000);
            if (i == 0) c.side = NO;
            if (i == 1) c.roomId = roomId(9);
            if (i == 2) c.hostBps = 100;
            if (i == 3) c.rivalyBps = 0;
            if (i == 4) c.host = bob.addr;
            if (i == 5) c.lockAt = lockAt + 1;
            if (i == 6) c.expiresAt = expiresAt + 1 days;
            vm.prank(relayer);
            vm.expectRevert(INVALID_SIGNER);
            rooms.stake(c, alice.addr, st.permit, st.sig);
        }
        // Someone else's wallet as the staker.
        vm.prank(relayer);
        vm.expectRevert(INVALID_SIGNER);
        rooms.stake(terms(R, YES, 1_000), bob.addr, st.permit, st.sig);
        // A different amount, with the permit adjusted to match, still fails the signature.
        ISignatureTransfer.PermitTransferFrom memory p2 = ISignatureTransfer.PermitTransferFrom({
            permitted: ISignatureTransfer.TokenPermissions({token: address(usdc), amount: 5_000 * UNITS}),
            nonce: st.permit.nonce,
            deadline: st.permit.deadline
        });
        vm.prank(relayer);
        vm.expectRevert(INVALID_SIGNER);
        rooms.stake(terms(R, YES, 5_000), alice.addr, p2, st.sig);
        // And the untouched original still works.
        submit(alice, st);
        assertEq(rooms.room(R).yesCents, 1_000);
    }

    function test_stake_cannotReplay() public {
        Signed memory st = signStake(alice, terms(R, YES, 1_000));
        submit(alice, st);
        // Same signature into another room is a different witness; into the same one the nonce is spent.
        vm.prank(relayer);
        rooms.refundStake(R, alice.addr);
        vm.prank(relayer);
        vm.expectRevert(INVALID_NONCE);
        rooms.stake(st.s, alice.addr, st.permit, st.sig);
    }

    function test_stake_refusesExpiredSignature() public {
        Signed memory st = signStakeFor(alice, terms(R, YES, 1_000), address(rooms), 77, block.timestamp + 60);
        vm.warp(block.timestamp + 61);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(SIGNATURE_EXPIRED, block.timestamp - 1));
        rooms.stake(st.s, alice.addr, st.permit, st.sig);
    }

    function test_stake_refusesSignatureForAnotherSpender() public {
        Signed memory st = signStakeFor(alice, terms(R, YES, 1_000), address(transfers), 5, block.timestamp + 60);
        vm.prank(relayer);
        vm.expectRevert(INVALID_SIGNER);
        rooms.stake(st.s, alice.addr, st.permit, st.sig);
    }

    function test_stake_refusesSignatureFromAnotherChain() public {
        vm.chainId(1);
        Signed memory st = signStake(alice, terms(R, YES, 1_000));
        vm.chainId(CHAIN_ID);
        vm.prank(relayer);
        vm.expectRevert(INVALID_SIGNER);
        rooms.stake(st.s, alice.addr, st.permit, st.sig);
    }

    function test_stakeWithUsdcPermit_firstStakeEver() public {
        User memory fresh = freshUser("fresh", 100);
        Signed memory st = signStake(fresh, terms(R, YES, 1_000));
        UsdcPermit memory up = usdcPermit(fresh, type(uint256).max, block.timestamp + 1 hours);
        vm.prank(relayer);
        rooms.stakeWithUsdcPermit(st.s, fresh.addr, st.permit, st.sig, up);
        assertEq(rooms.room(R).yesCents, 1_000);
        assertEq(usdc.allowance(fresh.addr, PERMIT2_ADDR), type(uint256).max);
    }

    function test_stakeWithUsdcPermit_survivesFrontRunPermit() public {
        User memory fresh = freshUser("fresh", 100);
        Signed memory st = signStake(fresh, terms(R, YES, 1_000));
        UsdcPermit memory up = usdcPermit(fresh, type(uint256).max, block.timestamp + 1 hours);
        // Someone sees the permit and submits it first.
        usdc.permit(fresh.addr, PERMIT2_ADDR, up.value, up.deadline, up.v, up.r, up.s);
        // The relayer's copy now fails inside (nonce used), and the stake still goes through.
        vm.prank(relayer);
        rooms.stakeWithUsdcPermit(st.s, fresh.addr, st.permit, st.sig, up);
        assertEq(rooms.room(R).yesCents, 1_000);
    }

    function test_stakeWithUsdcPermit_badPermitWithoutAllowanceFails() public {
        User memory fresh = freshUser("fresh", 100);
        Signed memory st = signStake(fresh, terms(R, YES, 1_000));
        UsdcPermit memory bobs = usdcPermit(bob, 1, block.timestamp + 1); // signed by someone else
        vm.prank(relayer);
        vm.expectRevert(); // no allowance: Permit2's transfer fails
        rooms.stakeWithUsdcPermit(st.s, fresh.addr, st.permit, st.sig, bobs);
    }

    function test_stake_againAfterRefund() public {
        doStake(alice, R, YES, 1_000);
        doStake(bob, R, NO, 1_000);
        vm.prank(relayer);
        rooms.refundStake(R, alice.addr);
        doStake(alice, R, NO, 3_000); // a fresh stake, a new slot
        RivalyRooms.Position memory p = rooms.position(R, alice.addr);
        assertEq(p.seq, 2);
        assertEq(p.side, NO);
        assertEq(rooms.room(R).yesCents, 0);
        assertEq(rooms.room(R).noCents, 4_000);
        assertEq(rooms.room(R).positionCount, 2);
        address[] memory slots = rooms.stakers(R, 0, 10);
        assertEq(slots.length, 3);
        assertEq(slots[0], alice.addr);
        assertEq(slots[2], alice.addr);
    }

    // ── Refunds before kick-off ──────────────────────────────────────────

    function test_refundStake() public {
        doStake(alice, R, YES, 1_000);
        doStake(bob, R, NO, 2_000);
        uint256 before = bal(alice.addr);
        vm.expectEmit(address(rooms));
        emit RivalyRooms.StakeRefunded(R, alice.addr, 1_000);
        vm.prank(relayer);
        rooms.refundStake(R, alice.addr);
        assertEq(bal(alice.addr), before + 1_000 * UNITS);
        assertEq(rooms.room(R).yesCents, 0);
        assertEq(rooms.room(R).positionCount, 1);
        assertEq(rooms.liabilitiesCents(), 2_000);
        assertEq(uint8(rooms.position(R, alice.addr).status), uint8(RivalyRooms.Status.Refunded));
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.NoPosition.selector);
        rooms.refundStake(R, alice.addr);
        vm.prank(relayer);
        rooms.refundStake(R, bob.addr);
        assertEq(rooms.room(R).noCents, 0);
    }

    function test_refundStake_neverAfterKickoff() public {
        doStake(alice, R, YES, 1_000);
        vm.warp(lockAt);
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.RefundAfterLock.selector);
        rooms.refundStake(R, alice.addr);
    }

    function test_refundStake_onlySoonAfterTheStake() public {
        doStake(alice, R, YES, 1_000);
        doStake(bob, R, YES, 1_000);
        uint256 at = block.timestamp;
        vm.warp(at + 15 minutes);
        vm.prank(relayer);
        rooms.refundStake(R, alice.addr);
        vm.warp(at + 15 minutes + 1);
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.RefundWindowClosed.selector);
        rooms.refundStake(R, bob.addr);
    }

    function test_settle_hugeStepCountNeverOverflows() public {
        _threePeople();
        finish(R, RivalyRooms.Outcome.Yes);
        assertFalse(rooms.settle(R, 1));
        assertTrue(rooms.settle(R, type(uint256).max));
        assertEq(rooms.stakers(R, 1, type(uint256).max).length, 2);
    }

    function test_refundStake_refusals() public {
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.NoRoom.selector);
        rooms.refundStake(R, alice.addr);
        doStake(alice, R, YES, 1_000);
        vm.prank(alice.addr);
        vm.expectRevert(RivalyRooms.NotRelayer.selector);
        rooms.refundStake(R, alice.addr);
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.NoPosition.selector);
        rooms.refundStake(R, bob.addr);
        resolveAs(R, RivalyRooms.Outcome.Void);
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.AlreadyResolved.selector);
        rooms.refundStake(R, alice.addr);
    }

    // ── Results ──────────────────────────────────────────────────────────

    function test_resolve() public {
        doStake(alice, R, YES, 1_000);
        vm.warp(lockAt);
        vm.expectEmit(address(rooms));
        emit RivalyRooms.Resolved(R, RivalyRooms.Outcome.Yes, block.timestamp + 30 minutes);
        resolveAs(R, RivalyRooms.Outcome.Yes);
        assertEq(uint8(rooms.room(R).outcome), uint8(RivalyRooms.Outcome.Yes));
        assertEq(rooms.payableAt(R), block.timestamp + 30 minutes);
    }

    function test_resolve_refusals() public {
        vm.prank(resolver);
        vm.expectRevert(RivalyRooms.NoRoom.selector);
        rooms.resolve(R, RivalyRooms.Outcome.Yes);
        doStake(alice, R, YES, 1_000);
        // Yes or no only after kick-off.
        vm.prank(resolver);
        vm.expectRevert(RivalyRooms.TooEarly.selector);
        rooms.resolve(R, RivalyRooms.Outcome.Yes);
        vm.warp(lockAt);
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.NotResolver.selector);
        rooms.resolve(R, RivalyRooms.Outcome.Yes);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.NotResolver.selector);
        rooms.resolve(R, RivalyRooms.Outcome.Yes);
        vm.prank(resolver);
        vm.expectRevert(RivalyRooms.BadOutcome.selector);
        rooms.resolve(R, RivalyRooms.Outcome.None);
        resolveAs(R, RivalyRooms.Outcome.No);
        vm.prank(resolver);
        vm.expectRevert(RivalyRooms.AlreadyResolved.selector);
        rooms.resolve(R, RivalyRooms.Outcome.Yes);
    }

    function test_resolve_notAfterExpiry() public {
        doStake(alice, R, YES, 1_000);
        vm.warp(expiresAt);
        vm.prank(resolver);
        vm.expectRevert(RivalyRooms.Expired.selector);
        rooms.resolve(R, RivalyRooms.Outcome.Yes);
    }

    function test_correctResult() public {
        _threePeople();
        vm.warp(lockAt);
        resolveAs(R, RivalyRooms.Outcome.No); // wrong
        vm.warp(block.timestamp + 29 minutes);
        vm.expectEmit(address(rooms));
        emit RivalyRooms.ResultCorrected(R, RivalyRooms.Outcome.No, RivalyRooms.Outcome.Yes);
        vm.prank(owner);
        rooms.correctResult(R, RivalyRooms.Outcome.Yes);
        // The window isn't restarted.
        vm.warp(block.timestamp + 1 minutes);
        rooms.claim(R, alice.addr);
        assertGt(bal(alice.addr), 10_000 * 100 * UNITS - 1_000 * UNITS);
    }

    function test_correctResult_refusals() public {
        _threePeople();
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.NotResolved.selector);
        rooms.correctResult(R, RivalyRooms.Outcome.Yes);
        // A void before kick-off can't be corrected to a result before kick-off.
        resolveAs(R, RivalyRooms.Outcome.Void);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.TooEarly.selector);
        rooms.correctResult(R, RivalyRooms.Outcome.Yes);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.SameOutcome.selector);
        rooms.correctResult(R, RivalyRooms.Outcome.Void);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.BadOutcome.selector);
        rooms.correctResult(R, RivalyRooms.Outcome.None);
        vm.prank(resolver);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, resolver));
        rooms.correctResult(R, RivalyRooms.Outcome.Void);

        bytes32 r2 = roomId(2);
        doStake(alice, r2, YES, 1_000);
        vm.warp(lockAt);
        resolveAs(r2, RivalyRooms.Outcome.Yes);
        vm.prank(owner);
        rooms.correctResult(r2, RivalyRooms.Outcome.No);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.AlreadyCorrected.selector);
        rooms.correctResult(r2, RivalyRooms.Outcome.Yes);
        vm.warp(block.timestamp + 30 minutes);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.WindowClosed.selector);
        rooms.correctResult(r2, RivalyRooms.Outcome.Yes);
    }

    function test_correctResult_notAfterSettled() public {
        doStake(alice, R, YES, 1_000);
        vm.warp(expiresAt);
        rooms.voidExpired(R);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.AlreadySettled.selector);
        rooms.correctResult(R, RivalyRooms.Outcome.Yes);
    }

    // ── Expiry ───────────────────────────────────────────────────────────

    function test_voidExpired_anyoneRefundsEveryone() public {
        _threePeople();
        vm.warp(expiresAt - 1);
        vm.expectRevert(RivalyRooms.NotExpired.selector);
        rooms.voidExpired(R);
        vm.warp(expiresAt);
        vm.prank(makeAddr("stranger"));
        vm.expectEmit(address(rooms));
        emit RivalyRooms.Voided(R);
        rooms.voidExpired(R);
        assertEq(rooms.payableAt(R), block.timestamp);
        // Payable straight away, full stakes back.
        uint256 a = bal(alice.addr);
        rooms.claim(R, alice.addr);
        assertEq(bal(alice.addr), a + 1_000 * UNITS);
        rooms.claim(R, carol.addr);
        rooms.claim(R, bob.addr);
        assertEq(bal(address(rooms)), 0);
        assertEq(rooms.liabilitiesCents(), 0);
        vm.expectRevert(RivalyRooms.AlreadyResolved.selector);
        rooms.voidExpired(R);
    }

    function test_voidExpired_refusals() public {
        vm.expectRevert(RivalyRooms.NoRoom.selector);
        rooms.voidExpired(R);
        doStake(alice, R, YES, 1_000);
        vm.warp(lockAt);
        resolveAs(R, RivalyRooms.Outcome.Yes);
        vm.warp(expiresAt);
        vm.expectRevert(RivalyRooms.AlreadyResolved.selector);
        rooms.voidExpired(R);
    }

    // ── Settlement maths ─────────────────────────────────────────────────

    /// Alice $10 YES, Bob $30 YES, Carol $50 NO; YES wins.
    /// pool 9000, profit 5000, fees 150 + 100, distributable 8750.
    /// Alice floor(1000*8750/4000) = 2187, Bob floor(3000*8750/4000) = 6562, leftover 1 to Bob (largest).
    function test_settle_exactSplit() public {
        doStake(alice, R, YES, 1_000);
        doStake(bob, R, YES, 3_000);
        doStake(carol, R, NO, 5_000);
        finish(R, RivalyRooms.Outcome.Yes);

        vm.expectEmit(address(rooms));
        emit RivalyRooms.Settled(R, RivalyRooms.Outcome.Yes, 9_000, 8_750, 150, 100, bob.addr, 1);
        assertTrue(rooms.settle(R, 10));

        assertEq(rooms.owed(R, alice.addr), 2_187);
        assertEq(rooms.owed(R, bob.addr), 6_563);
        assertEq(rooms.owed(R, carol.addr), 0);
        assertEq(rooms.hostBalanceCents(host), 100);
        assertEq(rooms.treasuryAccruedCents(), 150);

        uint256 a = bal(alice.addr);
        uint256 b = bal(bob.addr);
        vm.expectEmit(address(rooms));
        emit RivalyRooms.Paid(R, alice.addr, 2_187, true);
        rooms.claim(R, alice.addr);
        rooms.claim(R, bob.addr);
        assertEq(bal(alice.addr) - a, 2_187 * UNITS);
        assertEq(bal(bob.addr) - b, 6_563 * UNITS);
        vm.expectRevert(RivalyRooms.NothingOwed.selector);
        rooms.claim(R, carol.addr);
        vm.expectRevert(RivalyRooms.NothingOwed.selector);
        rooms.claim(R, alice.addr);

        vm.prank(host);
        rooms.claimHostFees(host);
        vm.prank(relayer);
        rooms.collectTreasury();
        assertEq(bal(host), 100 * UNITS);
        assertEq(bal(treasury), 150 * UNITS);
        assertEq(bal(address(rooms)), 0);
        assertEq(rooms.liabilitiesCents(), 0);
    }

    /// A tie for the largest winning stake: the earliest staker gets the leftover.
    /// Three $10 YES, one $10 NO: distributable 3950, shares 1316 each, leftover 2 to Alice.
    function test_settle_leftoverToEarliestOnTie() public {
        doStake(alice, R, YES, 1_000);
        doStake(bob, R, YES, 1_000);
        doStake(carol, R, YES, 1_000);
        doStake(dave, R, NO, 1_000);
        finish(R, RivalyRooms.Outcome.Yes);
        rooms.settle(R, 100);
        assertEq(rooms.room(R).dustStaker, alice.addr);
        assertEq(rooms.owed(R, alice.addr), 1_318);
        assertEq(rooms.owed(R, bob.addr), 1_316);
        assertEq(rooms.owed(R, carol.addr), 1_316);
    }

    function test_settle_nobodyOnWinningSideRefundsAllWithoutFees() public {
        doStake(alice, R, NO, 1_000);
        doStake(bob, R, NO, 2_000);
        finish(R, RivalyRooms.Outcome.Yes);
        rooms.claim(R, alice.addr);
        rooms.claim(R, bob.addr);
        assertEq(bal(alice.addr), 10_000 * 100 * UNITS);
        assertEq(bal(bob.addr), 10_000 * 100 * UNITS);
        assertEq(rooms.hostBalanceCents(host), 0);
        assertEq(rooms.treasuryAccruedCents(), 0);
    }

    function test_settle_everyoneOnWinningSideGetsStakeBack() public {
        doStake(alice, R, YES, 1_000);
        doStake(bob, R, YES, 2_500);
        finish(R, RivalyRooms.Outcome.Yes);
        rooms.claim(R, alice.addr);
        rooms.claim(R, bob.addr);
        assertEq(bal(alice.addr), 10_000 * 100 * UNITS);
        assertEq(bal(bob.addr), 10_000 * 100 * UNITS);
        assertEq(rooms.treasuryAccruedCents(), 0);
    }

    function test_settle_voidRefundsAll() public {
        _threePeople();
        resolveAs(R, RivalyRooms.Outcome.Void);
        vm.expectRevert(RivalyRooms.WindowOpen.selector);
        rooms.claim(R, alice.addr);
        vm.warp(block.timestamp + 30 minutes);
        address[] memory all = new address[](3);
        all[0] = alice.addr;
        all[1] = bob.addr;
        all[2] = carol.addr;
        rooms.claimMany(R, all);
        assertEq(bal(address(rooms)), 0);
        assertEq(bal(alice.addr), 10_000 * 100 * UNITS);
    }

    function test_settle_refusals() public {
        vm.expectRevert(RivalyRooms.NoRoom.selector);
        rooms.settle(R, 1);
        doStake(alice, R, YES, 1_000);
        vm.expectRevert(RivalyRooms.NotResolved.selector);
        rooms.settle(R, 1);
        vm.warp(lockAt);
        resolveAs(R, RivalyRooms.Outcome.Yes);
        vm.expectRevert(RivalyRooms.WindowOpen.selector);
        rooms.settle(R, 1);
        vm.warp(block.timestamp + 30 minutes);
        vm.expectRevert(RivalyRooms.BadAmount.selector);
        rooms.settle(R, 0);
        rooms.settle(R, 1);
        vm.expectRevert(RivalyRooms.AlreadySettled.selector);
        rooms.settle(R, 1);
    }

    function test_settle_inSteps() public {
        User[] memory people = new User[](7);
        for (uint256 i; i < 7; ++i) {
            people[i] = user(string.concat("p", vm.toString(i)), 1_000);
            doStake(people[i], R, i % 3 == 0 ? NO : YES, uint64(100 + i * 137));
        }
        finish(R, RivalyRooms.Outcome.Yes);
        assertFalse(rooms.settle(R, 3));
        assertEq(rooms.room(R).settleCursor, 3);
        vm.expectRevert(RivalyRooms.NothingOwed.selector); // not settled: owed is 0 until then
        this.externalOwedMustBePositive(R, people[1].addr);
        assertFalse(rooms.settle(R, 3));
        assertTrue(rooms.settle(R, 3));
        uint256 paid;
        for (uint256 i; i < 7; ++i) {
            paid += rooms.owed(R, people[i].addr);
        }
        RivalyRooms.RoomView memory v = rooms.room(R);
        assertEq(paid + v.rivalyFeeCents + v.hostFeeCents, uint256(v.yesCents) + v.noCents);
    }

    function externalOwedMustBePositive(bytes32 id, address who) external view {
        if (rooms.owed(id, who) == 0) revert RivalyRooms.NothingOwed();
    }

    function test_claim_settlesBigRoomsInSteps() public {
        uint256 n = 501;
        address[] memory list = new address[](n);
        for (uint256 i; i < n; ++i) {
            User memory u = user(string.concat("big", vm.toString(i)), 100);
            list[i] = u.addr;
            doStake(u, R, i % 2 == 0 ? YES : NO, 100);
        }
        finish(R, RivalyRooms.Outcome.Yes);
        vm.expectRevert(RivalyRooms.NotSettled.selector);
        rooms.claim(R, list[0]);
        assertFalse(rooms.settle(R, 500));
        rooms.claim(R, list[0]); // finishes the last step itself
        rooms.claimMany(R, list);
        assertEq(rooms.treasuryAccruedCents() + rooms.hostBalanceCents(host), rooms.liabilitiesCents());
    }

    function test_claim_settlesSmallRoomsItself() public {
        _threePeople();
        finish(R, RivalyRooms.Outcome.No);
        assertFalse(rooms.room(R).settled);
        rooms.claim(R, carol.addr);
        assertTrue(rooms.room(R).settled);
    }

    function test_claimMany_skipsLosersAndRepeats() public {
        _threePeople();
        finish(R, RivalyRooms.Outcome.Yes);
        address[] memory list = new address[](5);
        list[0] = alice.addr;
        list[1] = carol.addr; // lost
        list[2] = alice.addr; // repeat
        list[3] = dave.addr; // never staked
        list[4] = bob.addr;
        rooms.claimMany(R, list);
        assertEq(uint8(rooms.position(R, alice.addr).status), uint8(RivalyRooms.Status.Paid));
        assertEq(uint8(rooms.position(R, bob.addr).status), uint8(RivalyRooms.Status.Paid));
        assertEq(rooms.liabilitiesCents(), rooms.treasuryAccruedCents() + rooms.hostBalanceCents(host));
    }

    function test_claim_refundedStakeIsNotPaidAgain() public {
        doStake(alice, R, YES, 1_000);
        doStake(bob, R, NO, 1_000);
        vm.prank(relayer);
        rooms.refundStake(R, alice.addr);
        finish(R, RivalyRooms.Outcome.Void);
        vm.expectRevert(RivalyRooms.NothingOwed.selector);
        rooms.claim(R, alice.addr);
        rooms.claim(R, bob.addr);
        assertEq(bal(address(rooms)), 0);
    }

    function test_settle_restakedPersonCountsOnce() public {
        doStake(alice, R, YES, 1_000);
        doStake(bob, R, NO, 1_000);
        vm.prank(relayer);
        rooms.refundStake(R, alice.addr);
        doStake(alice, R, YES, 2_000);
        finish(R, RivalyRooms.Outcome.Yes);
        rooms.settle(R, 10);
        // pool 3000, winning 2000, profit 1000, fees 30 + 20, distributable 2950: all to Alice.
        assertEq(rooms.owed(R, alice.addr), 2_950);
        assertEq(rooms.room(R).dustStaker, alice.addr);
    }

    function test_settle_noFeeRoom() public {
        RivalyRooms.Stake memory s = terms(R, YES, 1_000);
        s.rivalyBps = 0;
        s.hostBps = 0;
        submit(alice, signStake(alice, s));
        s.side = NO;
        submit(bob, signStake(bob, s));
        finish(R, RivalyRooms.Outcome.No);
        assertEq(rooms.claim(R, bob.addr), 2_000);
        vm.startPrank(relayer);
        vm.expectRevert(RivalyRooms.NothingOwed.selector);
        rooms.claimHostFees(host);
        vm.expectRevert(RivalyRooms.NothingOwed.selector);
        rooms.collectTreasury();
        vm.stopPrank();
    }

    // ── Fees and stray money ─────────────────────────────────────────────

    function test_hostFeesAddUpAcrossRooms() public {
        _threePeople();
        bytes32 r2 = roomId(2);
        doStake(alice, r2, YES, 2_000);
        doStake(bob, r2, NO, 2_000);
        finish(R, RivalyRooms.Outcome.Yes);
        resolveAs(r2, RivalyRooms.Outcome.No);
        vm.warp(block.timestamp + 30 minutes);
        rooms.settle(R, 10);
        rooms.settle(r2, 10);
        // R: profit 5000 -> host 100. r2: profit 2000 -> host 40.
        assertEq(rooms.hostBalanceCents(host), 140);
        // A stranger can't empty a host's balance behind the app's back.
        vm.prank(makeAddr("anyone"));
        vm.expectRevert(RivalyRooms.NotAllowed.selector);
        rooms.claimHostFees(host);
        vm.expectEmit(address(rooms));
        emit RivalyRooms.HostFeesClaimed(host, 140);
        vm.prank(relayer);
        rooms.claimHostFees(host);
        assertEq(bal(host), 140 * UNITS);
    }

    function test_collectTreasury_goesToCurrentTreasury() public {
        _threePeople();
        finish(R, RivalyRooms.Outcome.Yes);
        rooms.settle(R, 10);
        address t2 = makeAddr("treasury2");
        vm.prank(owner);
        rooms.setTreasury(t2);
        vm.prank(makeAddr("anyone"));
        vm.expectRevert(RivalyRooms.NotAllowed.selector);
        rooms.collectTreasury();
        vm.prank(t2);
        rooms.collectTreasury();
        assertEq(bal(t2), 150 * UNITS);
    }

    function test_sweepSurplus_onlyTheExtra() public {
        _threePeople();
        usdc.mint(address(rooms), 777); // sent by mistake
        assertEq(rooms.surplus(), 777);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, relayer));
        rooms.sweepSurplus();
        vm.prank(owner);
        assertEq(rooms.sweepSurplus(), 777);
        assertEq(bal(treasury), 777);
        assertEq(bal(address(rooms)), 9_000 * UNITS);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.NothingOwed.selector);
        rooms.sweepSurplus();
    }

    // ── Owner settings ───────────────────────────────────────────────────

    function test_setKeys() public {
        address r2 = makeAddr("relayer2");
        vm.prank(owner);
        rooms.setRelayer(r2);
        assertEq(rooms.relayer(), r2);
        address s2 = makeAddr("resolver2");
        vm.prank(owner);
        rooms.setResolver(s2);
        assertEq(rooms.resolver(), s2);

        vm.startPrank(owner);
        vm.expectRevert(RivalyRooms.KeysNotDistinct.selector);
        rooms.setRelayer(s2);
        vm.expectRevert(RivalyRooms.KeysNotDistinct.selector);
        rooms.setResolver(r2);
        vm.expectRevert(RivalyRooms.KeysNotDistinct.selector);
        rooms.setRelayer(owner);
        vm.expectRevert(RivalyRooms.BadAddress.selector);
        rooms.setResolver(address(0));
        vm.expectRevert(RivalyRooms.BadAddress.selector);
        rooms.setTreasury(address(0));
        vm.expectRevert(RivalyRooms.BadAddress.selector);
        rooms.setTreasury(address(rooms));
        vm.stopPrank();

        vm.prank(r2);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, r2));
        rooms.setRelayer(makeAddr("x"));
    }

    function test_setCaps_bounds() public {
        RivalyRooms.Caps memory c = appCaps();
        vm.startPrank(owner);
        c.maxStakeCents = 100_000_001;
        vm.expectRevert(RivalyRooms.CapOutOfBounds.selector);
        rooms.setCaps(c);
        c = appCaps();
        c.minStakeCents = 500;
        c.maxStakeCents = 400;
        vm.expectRevert(RivalyRooms.CapOutOfBounds.selector);
        rooms.setCaps(c);
        c = appCaps();
        c.maxPoolCents = 10_000_000_001;
        vm.expectRevert(RivalyRooms.CapOutOfBounds.selector);
        rooms.setCaps(c);
        c = appCaps();
        c.maxStakeCents = 1_000;
        c.maxPoolCents = 1_999; // half of it can't hold one largest stake
        vm.expectRevert(RivalyRooms.CapOutOfBounds.selector);
        rooms.setCaps(c);
        c = appCaps();
        c.maxTotalHeldCents = c.maxPoolCents - 1;
        vm.expectRevert(RivalyRooms.CapOutOfBounds.selector);
        rooms.setCaps(c);
        vm.stopPrank();
    }

    function test_ownership_twoStepsAndNeverAKey() public {
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.RenounceDisabled.selector);
        rooms.renounceOwnership();
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.KeysNotDistinct.selector);
        rooms.transferOwnership(relayer);

        address safe = makeAddr("safe");
        vm.prank(owner);
        rooms.transferOwnership(safe);
        assertEq(rooms.owner(), owner);
        // The pending owner made a key meanwhile: accepting is refused.
        vm.prank(owner);
        rooms.setRelayer(safe);
        vm.prank(safe);
        vm.expectRevert(RivalyRooms.KeysNotDistinct.selector);
        rooms.acceptOwnership();
        vm.prank(owner);
        rooms.setRelayer(relayer);
        vm.prank(safe);
        rooms.acceptOwnership();
        assertEq(rooms.owner(), safe);
    }

    // ── Views ────────────────────────────────────────────────────────────

    function test_views() public {
        assertEq(rooms.payableAt(R), 0);
        assertEq(rooms.owed(R, alice.addr), 0);
        assertEq(rooms.stakers(R, 0, 10).length, 0);
        _threePeople();
        address[] memory page = rooms.stakers(R, 1, 1);
        assertEq(page.length, 1);
        assertEq(page[0], bob.addr);
        assertEq(rooms.stakers(R, 2, 99).length, 1);
        assertEq(rooms.stakers(R, 3, 1).length, 0);
        assertEq(rooms.room(R).stakerSlots, 3);
    }

    // ── Helpers ──────────────────────────────────────────────────────────

    function _threePeople() internal {
        doStake(alice, R, YES, 1_000);
        doStake(bob, R, YES, 3_000);
        doStake(carol, R, NO, 5_000);
    }

    function _expectStakeRevert(User memory u, RivalyRooms.Stake memory s, bytes4 err) internal {
        Signed memory st = signStake(u, s);
        vm.prank(relayer);
        vm.expectRevert(err);
        rooms.stake(st.s, u.addr, st.permit, st.sig);
    }
}
