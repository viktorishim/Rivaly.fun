// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Base} from "./Base.t.sol";
import {RivalyRooms} from "../src/RivalyRooms.sol";

/// The emergency stops (SPEC §6.12): what the guardian can do, and everything it can't.
contract GuardianTest is Base {
    bytes32 internal R = roomId(1);
    uint8 internal constant YES = 1;
    uint8 internal constant NO = 2;
    User internal alice;
    User internal bob;

    function setUp() public override {
        super.setUp();
        alice = user("alice", 10_000);
        bob = user("bob", 10_000);
    }

    function _resolvedRoom(RivalyRooms.Outcome o) internal {
        doStake(alice, R, YES, 1_000);
        doStake(bob, R, NO, 1_000);
        vm.warp(lockAt);
        resolveAs(R, o);
    }

    function test_setGuardian_rules() public {
        assertEq(rooms.guardian(), guardian);
        address g2 = makeAddr("g2");
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, guardian));
        rooms.setGuardian(g2);

        vm.startPrank(owner);
        vm.expectRevert(RivalyRooms.BadAddress.selector);
        rooms.setGuardian(address(0));
        vm.expectRevert(RivalyRooms.KeysNotDistinct.selector);
        rooms.setGuardian(relayer);
        vm.expectRevert(RivalyRooms.KeysNotDistinct.selector);
        rooms.setGuardian(resolver);
        vm.expectRevert(RivalyRooms.KeysNotDistinct.selector);
        rooms.setGuardian(owner);
        vm.expectRevert(RivalyRooms.KeysNotDistinct.selector);
        rooms.setRelayer(guardian);
        vm.expectRevert(RivalyRooms.KeysNotDistinct.selector);
        rooms.setResolver(guardian);
        vm.expectRevert(RivalyRooms.KeysNotDistinct.selector);
        rooms.transferOwnership(guardian);
        vm.expectEmit(address(rooms));
        emit RivalyRooms.GuardianSet(g2);
        rooms.setGuardian(g2);
        vm.stopPrank();

        vm.prank(guardian); // the old key stops working at once
        vm.expectRevert(RivalyRooms.NotGuardian.selector);
        rooms.pauseStakes();
    }

    function test_pendingOwnerMadeGuardian_cannotAccept() public {
        address safe = makeAddr("safe");
        vm.startPrank(owner);
        rooms.transferOwnership(safe);
        rooms.setGuardian(safe);
        vm.stopPrank();
        vm.prank(safe);
        vm.expectRevert(RivalyRooms.KeysNotDistinct.selector);
        rooms.acceptOwnership();
    }

    function test_onlyGuardianOrOwnerCanStop() public {
        _resolvedRoom(RivalyRooms.Outcome.Yes);
        address[3] memory others = [relayer, resolver, alice.addr];
        for (uint256 i; i < others.length; ++i) {
            vm.startPrank(others[i]);
            vm.expectRevert(RivalyRooms.NotGuardian.selector);
            rooms.pauseStakes();
            vm.expectRevert(RivalyRooms.NotGuardian.selector);
            rooms.pauseResults();
            vm.expectRevert(RivalyRooms.NotGuardian.selector);
            rooms.holdResult(R);
            vm.expectRevert(RivalyRooms.NotGuardian.selector);
            rooms.closeStakes(R);
            vm.stopPrank();
        }
        vm.startPrank(owner);
        rooms.pauseStakes();
        rooms.pauseResults();
        rooms.holdResult(R);
        vm.stopPrank();
    }

    function test_guardianCannotRestartAnything() public {
        _resolvedRoom(RivalyRooms.Outcome.Yes);
        vm.startPrank(guardian);
        rooms.pauseStakes();
        rooms.pauseResults();
        rooms.holdResult(R);
        bytes memory no = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, guardian);
        vm.expectRevert(no);
        rooms.unpauseStakes();
        vm.expectRevert(no);
        rooms.unpauseResults();
        vm.expectRevert(no);
        rooms.releaseHold(R);
        vm.expectRevert(no);
        rooms.correctResult(R, RivalyRooms.Outcome.No);
        vm.expectRevert(no);
        rooms.reopenRoom(R);
        vm.expectRevert(no);
        rooms.sweepSurplus();
        vm.expectRevert(no);
        rooms.setTreasury(guardian);
        vm.expectRevert(RivalyRooms.NotResolver.selector);
        rooms.resolve(R, RivalyRooms.Outcome.No);
        vm.expectRevert(RivalyRooms.NotRelayer.selector);
        rooms.refundStake(R, alice.addr);
        vm.stopPrank();
    }

    function test_pauseResults_stopsOnlyNewResults() public {
        _resolvedRoom(RivalyRooms.Outcome.Yes);
        bytes32 r2 = roomId(2);
        lockAt = uint40(block.timestamp + 1 days);
        expiresAt = lockAt + 14 days;
        doStake(alice, r2, YES, 500);
        doStake(bob, r2, NO, 500);

        vm.prank(guardian);
        rooms.pauseResults();
        vm.warp(lockAt);
        vm.prank(resolver);
        vm.expectRevert(RivalyRooms.ResultsArePaused.selector);
        rooms.resolve(r2, RivalyRooms.Outcome.Yes);

        // The room that already had its result still pays.
        assertEq(rooms.claim(R, alice.addr), 1_950);

        // Never restarted: everyone in the other room gets their stake back at expiry.
        vm.warp(expiresAt);
        rooms.voidExpired(r2);
        assertEq(rooms.claim(r2, alice.addr), 500);
        assertEq(rooms.claim(r2, bob.addr), 500);
    }

    function test_unpauseResults_byOwner() public {
        doStake(alice, R, YES, 500);
        vm.prank(guardian);
        rooms.pauseResults();
        vm.prank(owner);
        rooms.unpauseResults();
        vm.warp(lockAt);
        resolveAs(R, RivalyRooms.Outcome.Yes);
    }

    function test_hold_givesTheOwnerADayToCorrect() public {
        _resolvedRoom(RivalyRooms.Outcome.No); // wrong: yes won
        uint256 postedAt = block.timestamp;
        vm.warp(postedAt + 29 minutes);
        vm.expectEmit(address(rooms));
        emit RivalyRooms.ResultHeld(R, postedAt + 24 hours);
        vm.prank(guardian);
        rooms.holdResult(R);
        assertTrue(rooms.isHeld(R));
        assertEq(rooms.payableAt(R), postedAt + 24 hours);

        vm.warp(postedAt + 10 hours);
        vm.expectRevert(RivalyRooms.WindowOpen.selector);
        rooms.settle(R, 10);
        vm.expectRevert(RivalyRooms.WindowOpen.selector);
        rooms.claim(R, bob.addr);

        vm.startPrank(owner);
        rooms.correctResult(R, RivalyRooms.Outcome.Yes);
        vm.expectRevert(RivalyRooms.AlreadyCorrected.selector);
        rooms.correctResult(R, RivalyRooms.Outcome.No);
        rooms.releaseHold(R); // checked: pay now
        vm.stopPrank();
        assertFalse(rooms.isHeld(R));
        assertEq(rooms.claim(R, alice.addr), 1_950);
        vm.expectRevert(RivalyRooms.NothingOwed.selector);
        rooms.claim(R, bob.addr);
    }

    /// A stolen guardian, or an owner who never answers: the money still moves after a day.
    function test_hold_endsByItself() public {
        _resolvedRoom(RivalyRooms.Outcome.Yes);
        uint256 postedAt = block.timestamp;
        vm.prank(guardian);
        rooms.holdResult(R);
        vm.prank(guardian);
        vm.expectRevert(RivalyRooms.AlreadyHeld.selector);
        rooms.holdResult(R);
        vm.warp(postedAt + 24 hours - 1);
        vm.expectRevert(RivalyRooms.WindowOpen.selector);
        rooms.claim(R, alice.addr);
        vm.warp(postedAt + 24 hours);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.WindowClosed.selector);
        rooms.correctResult(R, RivalyRooms.Outcome.No);
        assertEq(rooms.claim(R, alice.addr), 1_950);
    }

    /// Released after the 30 minutes: it can be neither held nor corrected again.
    function test_release_cannotBeHeldAgainAfterTheWindow() public {
        _resolvedRoom(RivalyRooms.Outcome.Yes);
        vm.prank(guardian);
        rooms.holdResult(R);
        vm.warp(block.timestamp + 2 hours);
        vm.prank(owner);
        rooms.releaseHold(R);
        vm.prank(guardian);
        vm.expectRevert(RivalyRooms.WindowClosed.selector);
        rooms.holdResult(R);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.WindowClosed.selector);
        rooms.correctResult(R, RivalyRooms.Outcome.No);
        assertEq(rooms.payableAt(R), block.timestamp - 2 hours + 30 minutes);
        rooms.settle(R, 10);
    }

    function test_hold_refusals() public {
        vm.startPrank(guardian);
        vm.expectRevert(RivalyRooms.NoRoom.selector);
        rooms.holdResult(R);
        vm.stopPrank();
        doStake(alice, R, YES, 1_000);
        vm.prank(guardian);
        vm.expectRevert(RivalyRooms.NotResolved.selector);
        rooms.holdResult(R);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.NotHeld.selector);
        rooms.releaseHold(R);
        vm.warp(lockAt);
        resolveAs(R, RivalyRooms.Outcome.Yes);
        uint256 at = block.timestamp;
        vm.warp(at + 30 minutes);
        vm.prank(guardian);
        vm.expectRevert(RivalyRooms.WindowClosed.selector);
        rooms.holdResult(R);
    }

    /// Nobody can hold back the refunds of a room voided at expiry.
    function test_hold_neverAnExpiryVoid() public {
        doStake(alice, R, YES, 1_000);
        vm.warp(expiresAt);
        rooms.voidExpired(R);
        vm.prank(guardian);
        vm.expectRevert(RivalyRooms.AlreadySettled.selector);
        rooms.holdResult(R);
        assertEq(rooms.claim(R, alice.addr), 1_000);
    }

    function test_release_refusedOnceSettled() public {
        _resolvedRoom(RivalyRooms.Outcome.Yes);
        vm.prank(guardian);
        rooms.holdResult(R);
        vm.warp(block.timestamp + 24 hours);
        rooms.settle(R, 10);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.AlreadySettled.selector);
        rooms.releaseHold(R);
    }

    // ── A void undone, and a match that starts early ─────────────────────

    function test_reopen_undoesAWrongVoidBeforeKickoff() public {
        doStake(alice, R, YES, 1_000);
        resolveAs(R, RivalyRooms.Outcome.Void); // days early, by a stolen or mistaken key
        vm.prank(guardian);
        rooms.holdResult(R);
        vm.warp(block.timestamp + 1 hours);
        vm.expectEmit(address(rooms));
        emit RivalyRooms.RoomReopened(R);
        vm.prank(owner);
        rooms.reopenRoom(R);
        assertFalse(rooms.isHeld(R));
        assertEq(rooms.payableAt(R), 0);
        vm.expectRevert(RivalyRooms.NotResolved.selector);
        rooms.settle(R, 10);

        doStake(bob, R, NO, 1_000); // stakes are open again
        vm.warp(lockAt);
        resolveAs(R, RivalyRooms.Outcome.No); // wrong, and the owner's one correction is still there
        vm.prank(owner);
        rooms.correctResult(R, RivalyRooms.Outcome.Yes);
        vm.warp(block.timestamp + 30 minutes);
        assertEq(rooms.claim(R, alice.addr), 1_950);
    }

    function test_reopen_refusals() public {
        doStake(alice, R, YES, 1_000);
        vm.startPrank(owner);
        vm.expectRevert(RivalyRooms.BadOutcome.selector);
        rooms.reopenRoom(R); // no result to undo
        vm.stopPrank();
        uint256 snap = vm.snapshotState();

        resolveAs(R, RivalyRooms.Outcome.Void);
        vm.warp(block.timestamp + 30 minutes);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.WindowClosed.selector);
        rooms.reopenRoom(R);
        rooms.settle(R, 10);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.AlreadySettled.selector);
        rooms.reopenRoom(R);
        vm.revertToState(snap);

        // Once the match is on, a void is corrected to a result, never reopened to new stakes.
        vm.warp(lockAt);
        snap = vm.snapshotState();
        resolveAs(R, RivalyRooms.Outcome.Void);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.RoomNotOpen.selector);
        rooms.reopenRoom(R);
        vm.revertToState(snap);
        resolveAs(R, RivalyRooms.Outcome.Yes);
        vm.prank(owner);
        vm.expectRevert(RivalyRooms.BadOutcome.selector);
        rooms.reopenRoom(R);
    }

    function test_closeStakes_whenTheMatchStartsEarly() public {
        doStake(alice, R, YES, 1_000);
        doStake(bob, R, NO, 1_000);
        vm.warp(block.timestamp + 10 minutes);
        vm.prank(guardian);
        rooms.closeStakes(R);
        assertEq(rooms.room(R).lockAt, block.timestamp);
        assertEq(rooms.room(R).expiresAt, expiresAt);

        User memory carol = user("carol", 1_000);
        Signed memory st = signStake(carol, terms(R, YES, 1_000));
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.TermsMismatch.selector);
        rooms.stake(st.s, carol.addr, st.permit, st.sig);
        RivalyRooms.Stake memory s = terms(R, YES, 1_000);
        s.lockAt = uint40(block.timestamp);
        st = signStake(carol, s);
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.RoomNotOpen.selector);
        rooms.stake(st.s, carol.addr, st.permit, st.sig);
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.RefundAfterLock.selector);
        rooms.refundStake(R, bob.addr);
        vm.prank(guardian);
        vm.expectRevert(RivalyRooms.RoomNotOpen.selector);
        rooms.closeStakes(R);

        finishNow(RivalyRooms.Outcome.Yes);
        assertEq(rooms.claim(R, alice.addr), 1_950);
    }

    function finishNow(RivalyRooms.Outcome o) internal {
        resolveAs(R, o);
        vm.warp(block.timestamp + 30 minutes);
    }

    /// Whatever moment the result is held at, payouts and corrections never overlap.
    function testFuzz_correctionAndPayoutNeverOverlap(uint256 holdAfter, uint256 at, bool hold) public {
        _resolvedRoom(RivalyRooms.Outcome.Yes);
        uint256 postedAt = block.timestamp;
        if (hold) {
            vm.warp(postedAt + bound(holdAfter, 0, 30 minutes - 1));
            vm.prank(guardian);
            rooms.holdResult(R);
        }
        vm.warp(bound(at, block.timestamp, postedAt + 2 days));
        uint256 snap = vm.snapshotState();
        vm.prank(owner);
        (bool corrected,) = address(rooms).call(abi.encodeCall(rooms.correctResult, (R, RivalyRooms.Outcome.No)));
        vm.revertToState(snap);
        (bool settled,) = address(rooms).call(abi.encodeCall(rooms.settle, (R, 10)));
        assertTrue(corrected != settled, "exactly one is possible at any moment");
    }
}
