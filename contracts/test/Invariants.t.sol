// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {Base} from "./Base.t.sol";
import {RivalyRooms} from "../src/RivalyRooms.sol";
import {TestUSDC} from "../src/TestUSDC.sol";
import {ISignatureTransfer} from "../src/interfaces/ISignatureTransfer.sol";

/// Drives the escrow with random sequences of everything anyone can do, and
/// keeps its own books ("ghosts") to check the contract against.
contract Handler is Test {
    Base internal base;
    RivalyRooms internal rooms;
    TestUSDC internal usdc;
    address internal relayer;
    address internal resolver;
    address internal owner;
    address internal guardian;
    address internal host;

    uint256 internal constant UNITS = 10_000;
    uint256 internal constant N_USERS = 6;

    address[] public users;
    uint256[] internal keys;
    bytes32[] public roomIds;
    mapping(bytes32 => RivalyRooms.Stake) public termsOf;

    // Ghosts.
    uint256 public minted;
    uint256 public stakesAfterLock; // must stay 0
    uint256 public refundsAfterLock; // must stay 0
    uint256 public voidExpiredFailures; // must stay 0
    uint256 public payoutsToNonStakers; // must stay 0
    mapping(bytes32 => mapping(address => uint256)) public paidTo;
    mapping(bytes32 => mapping(address => uint256)) public payCount;
    mapping(bytes32 => uint256) public paidOut;
    uint256 internal nonce = 1_000_000;

    // How much really happened (so a passing run isn't an empty one).
    uint256 public okStakes;
    uint256 public okRefunds;
    uint256 public okResolves;
    uint256 public okCorrections;
    uint256 public okExpiryVoids;
    uint256 internal expireCalls;
    uint256 public okSettles;
    uint256 public okClaims;
    uint256 public okHostClaims;
    uint256 public okSweeps;
    uint256 public okHolds;
    uint256 public okReleases;
    uint256 public settledInsideWindow; // must stay 0

    constructor(Base b, RivalyRooms r, TestUSDC u, address rel, address res, address own, address g, address h) {
        base = b;
        rooms = r;
        usdc = u;
        relayer = rel;
        resolver = res;
        owner = own;
        guardian = g;
        host = h;
    }

    /// Called once the handler owns Test USDC.
    function init() external {
        require(users.length == 0, "once");
        for (uint256 i; i < N_USERS; ++i) {
            (address a, uint256 k) = makeAddrAndKey(string.concat("inv", vm.toString(i)));
            users.push(a);
            keys.push(k);
            usdc.mint(a, 1e15);
            minted += 1e15;
            vm.prank(a);
            usdc.approve(0x000000000022D473030F116dDEE9F6B43aC78BA3, type(uint256).max);
        }
        _newRoom(2 hours);
    }

    // ── Actions ──────────────────────────────────────────────────────────

    function newRoom(uint256 lockIn) external {
        if (roomIds.length >= 40) return;
        _newRoom(bound(lockIn, 10 minutes, 2 days));
    }

    function _newRoom(uint256 lockIn) internal {
        bytes32 id = bytes32(uint256(roomIds.length + 1) << 128);
        uint40 lockAt = uint40(block.timestamp + lockIn);
        termsOf[id] = RivalyRooms.Stake({
            roomId: id,
            side: 0,
            amountCents: 0,
            host: host,
            rivalyBps: uint16(roomIds.length % 3 == 0 ? 0 : 300),
            hostBps: uint16(roomIds.length % 3 == 0 ? 0 : 200),
            lockAt: lockAt,
            expiresAt: lockAt + 3 days
        });
        roomIds.push(id);
    }

    // Stakes and claims are the money paths, so they're offered more often.
    function stake2(uint256 a, uint256 b, bool c, uint256 d) external {
        stake(a, b, c, d);
    }

    function stake3(uint256 a, uint256 b, bool c, uint256 d) external {
        stake(a, b, c, d);
    }

    function claim2(uint256 a, uint256 b) external {
        claim(a, b);
    }

    function stake(uint256 roomSeed, uint256 userSeed, bool yes, uint256 amountSeed) public {
        // Mostly an open room (a new one if none is); sometimes any room, to try the refusals.
        bytes32 id = roomSeed % 5 == 0 ? roomIds[roomSeed % roomIds.length] : _openRoom(roomSeed);
        uint256 u = userSeed % N_USERS;
        RivalyRooms.Stake memory s = termsOf[id];
        s.side = yes ? 1 : 2;
        // Mostly small stakes, sometimes large, to stress the rounding.
        s.amountCents = uint64(amountSeed % 4 == 0 ? bound(amountSeed, 100, 100_000_000) : bound(amountSeed, 100, 5_000));
        ISignatureTransfer.PermitTransferFrom memory permit = ISignatureTransfer.PermitTransferFrom({
            permitted: ISignatureTransfer.TokenPermissions({token: address(usdc), amount: uint256(s.amountCents) * UNITS}),
            nonce: nonce++,
            deadline: block.timestamp + 1 hours
        });
        bytes32 witness = keccak256(
            abi.encode(rooms.STAKE_TYPEHASH(), s.roomId, s.side, s.amountCents, s.host, s.rivalyBps, s.hostBps, s.lockAt, s.expiresAt)
        );
        bytes memory sig = _sign(keys[u], permit, witness);
        vm.prank(relayer);
        try rooms.stake(s, users[u], permit, sig) {
            okStakes++;
            if (block.timestamp >= s.lockAt) stakesAfterLock++;
        } catch {}
    }

    function refund(uint256 roomSeed, uint256 userSeed) external {
        bytes32 id = roomSeed % 4 == 0 ? roomIds[roomSeed % roomIds.length] : _pick(roomSeed, _isOpenWithStakes);
        address who = users[userSeed % N_USERS];
        for (uint256 k; k < N_USERS && userSeed % 4 != 0; ++k) {
            address c = users[(userSeed + k) % N_USERS];
            if (rooms.position(id, c).status == RivalyRooms.Status.Active) {
                who = c;
                break;
            }
        }
        uint256 before = usdc.balanceOf(who);
        vm.prank(relayer);
        try rooms.refundStake(id, who) {
            okRefunds++;
            if (block.timestamp >= termsOf[id].lockAt) refundsAfterLock++;
            assertEq(usdc.balanceOf(who) - before, uint256(rooms.position(id, who).amountCents) * UNITS);
        } catch {}
    }

    function resolve(uint256 roomSeed, uint8 outcomeSeed) external {
        bytes32 id = _pick(roomSeed, _isUnresolvedStarted);
        vm.prank(resolver);
        try rooms.resolve(id, RivalyRooms.Outcome(1 + outcomeSeed % 3)) {
            okResolves++;
        } catch {}
    }

    function correct(uint256 roomSeed, uint8 outcomeSeed) external {
        bytes32 id = roomIds[roomSeed % roomIds.length];
        vm.prank(owner);
        try rooms.correctResult(id, RivalyRooms.Outcome(1 + outcomeSeed % 3)) {
            okCorrections++;
        } catch {}
    }

    function hold(uint256 roomSeed) external {
        bytes32 id = _pick(roomSeed, _isResolvedUnsettled);
        vm.prank(guardian);
        try rooms.holdResult(id) {
            okHolds++;
        } catch {}
    }

    function release(uint256 roomSeed) external {
        bytes32 id = _pick(roomSeed, _isHeldRoom);
        vm.prank(owner);
        try rooms.releaseHold(id) {
            okReleases++;
        } catch {}
    }

    /// The guardian freezes results; the owner restarts them in the same step or a later one.
    function freeze(bool on) external {
        if (on) {
            vm.prank(guardian);
            rooms.pauseResults();
        } else {
            vm.prank(owner);
            rooms.unpauseResults();
        }
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 8 hours));
    }

    function voidExpired(uint256 roomSeed) external {
        bytes32 id = roomSeed % 4 == 0 ? roomIds[roomSeed % roomIds.length] : _pick(roomSeed, _isExpiredUnresolved);
        RivalyRooms.RoomView memory v = rooms.room(id);
        bool shouldWork = v.lockAt != 0 && v.outcome == RivalyRooms.Outcome.None && block.timestamp >= v.expiresAt;
        try rooms.voidExpired(id) {
            okExpiryVoids++;
        } catch {
            if (shouldWork) voidExpiredFailures++;
        }
    }

    /// Expiry voids need a room nobody resolved for days; plain warps rarely get
    /// there before a result, so this jumps straight to one room's expiry.
    function expireAndVoid(uint256 roomSeed) external {
        // A jump of days closes every open window in the run, so it waits for the
        // run's last stretch (about 1 call in 30 lands here, of 500 per run).
        if (++expireCalls < 12) return;
        bytes32 id = _pick(roomSeed, _isUnresolvedStarted);
        RivalyRooms.RoomView memory v = rooms.room(id);
        if (v.lockAt == 0 || v.outcome != RivalyRooms.Outcome.None) return;
        if (block.timestamp < v.expiresAt) vm.warp(v.expiresAt);
        try rooms.voidExpired(id) {
            okExpiryVoids++;
        } catch {
            voidExpiredFailures++;
        }
    }

    function settle(uint256 roomSeed, uint256 steps) external {
        bytes32 id = _pick(roomSeed, _isResolvedUnsettled);
        uint256 payable_ = rooms.payableAt(id);
        try rooms.settle(id, bound(steps, 1, 4)) returns (bool done) {
            if (block.timestamp < payable_) settledInsideWindow++;
            if (done) okSettles++;
        } catch {}
    }

    function claim(uint256 roomSeed, uint256 userSeed) public {
        bytes32 id = _pick(roomSeed, _isResolved);
        address who = users[userSeed % N_USERS];
        // Mostly someone with an active position there.
        if (userSeed % 4 != 0) {
            for (uint256 k; k < N_USERS; ++k) {
                address c = users[(userSeed + k) % N_USERS];
                if (rooms.position(id, c).status == RivalyRooms.Status.Active) {
                    who = c;
                    break;
                }
            }
        }
        uint256 before = usdc.balanceOf(who);
        try rooms.claim(id, who) returns (uint64 cents) {
            assertEq(usdc.balanceOf(who) - before, uint256(cents) * UNITS);
            paidTo[id][who] += cents;
            paidOut[id] += cents;
            payCount[id][who]++;
            okClaims++;
        } catch {}
    }

    function claimHost() external {
        vm.prank(relayer);
        try rooms.claimHostFees(host) {
            okHostClaims++;
        } catch {}
    }

    function collect() external {
        vm.prank(relayer);
        try rooms.collectTreasury() {} catch {}
    }

    function reopen(uint256 roomSeed) external {
        vm.prank(owner);
        try rooms.reopenRoom(roomIds[roomSeed % roomIds.length]) {} catch {}
    }

    function closeEarly(uint256 roomSeed) external {
        if (roomSeed % 8 != 0) return; // rarely: a closed room takes no more stakes
        vm.prank(guardian);
        try rooms.closeStakes(roomIds[(roomSeed / 8) % roomIds.length]) {} catch {}
    }

    function donate(uint256 amount) external {
        amount = bound(amount, 1, 1e9);
        usdc.mint(address(rooms), amount);
        minted += amount;
    }

    function sweep() external {
        vm.prank(owner);
        try rooms.sweepSurplus() {
            okSweeps++;
        } catch {}
    }

    // ── Helpers ──────────────────────────────────────────────────────────

    /// The first room from `seed` onwards that matches, or the seed's room if none does.
    function _pick(uint256 seed, function(RivalyRooms.RoomView memory) view returns (bool) ok) internal view returns (bytes32) {
        uint256 n = roomIds.length;
        for (uint256 k; k < n; ++k) {
            bytes32 id = roomIds[(seed + k) % n];
            if (ok(rooms.room(id))) return id;
        }
        return roomIds[seed % n];
    }

    function _openRoom(uint256 seed) internal returns (bytes32) {
        uint256 n = roomIds.length;
        for (uint256 k; k < n; ++k) {
            bytes32 id = roomIds[(seed + k) % n];
            if (block.timestamp < termsOf[id].lockAt && rooms.room(id).outcome == RivalyRooms.Outcome.None) return id;
        }
        if (n < 40) {
            _newRoom(10 minutes + seed % 2 days);
            return roomIds[n];
        }
        return roomIds[seed % n];
    }

    function _isUnresolvedStarted(RivalyRooms.RoomView memory v) internal view returns (bool) {
        return v.lockAt != 0 && v.outcome == RivalyRooms.Outcome.None && block.timestamp >= v.lockAt;
    }

    function _isResolvedUnsettled(RivalyRooms.RoomView memory v) internal pure returns (bool) {
        return v.outcome != RivalyRooms.Outcome.None && !v.settled;
    }

    function _isHeldRoom(RivalyRooms.RoomView memory v) internal pure returns (bool) {
        return v.outcome != RivalyRooms.Outcome.None && !v.settled && !v.expiryVoid;
    }

    function _isOpenWithStakes(RivalyRooms.RoomView memory v) internal view returns (bool) {
        return v.positionCount > 0 && v.outcome == RivalyRooms.Outcome.None && block.timestamp < v.lockAt;
    }

    function _isExpiredUnresolved(RivalyRooms.RoomView memory v) internal view returns (bool) {
        return v.lockAt != 0 && v.outcome == RivalyRooms.Outcome.None && block.timestamp >= v.expiresAt;
    }

    function _isResolved(RivalyRooms.RoomView memory v) internal pure returns (bool) {
        return v.outcome != RivalyRooms.Outcome.None;
    }

    function roomCount() external view returns (uint256) {
        return roomIds.length;
    }

    function userCount() external pure returns (uint256) {
        return N_USERS;
    }

    function _sign(uint256 key, ISignatureTransfer.PermitTransferFrom memory permit, bytes32 witness)
        internal
        view
        returns (bytes memory)
    {
        bytes32 typeHash = keccak256(
            abi.encodePacked(
                "PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline,",
                rooms.STAKE_WITNESS_TYPE()
            )
        );
        bytes32 tp = keccak256(
            abi.encode(keccak256("TokenPermissions(address token,uint256 amount)"), permit.permitted.token, permit.permitted.amount)
        );
        bytes32 structHash = keccak256(abi.encode(typeHash, tp, address(rooms), permit.nonce, permit.deadline, witness));
        bytes32 digest = keccak256(
            abi.encodePacked("\x19\x01", ISignatureTransfer(0x000000000022D473030F116dDEE9F6B43aC78BA3).DOMAIN_SEPARATOR(), structHash)
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }
}

/// SPEC §12: the rules that must hold after any sequence of actions.
contract InvariantsTest is Base {
    Handler internal h;
    /// Each run appends what it really did to cache/invariant-stats.csv, so the
    /// campaign can be checked for real activity (a pass over empty runs proves nothing).
    function afterInvariant() external {
        string memory row = string.concat(
            vm.toString(h.okStakes()), ",", vm.toString(h.okRefunds()), ",", vm.toString(h.okResolves()), ",",
            vm.toString(h.okCorrections()), ",", vm.toString(h.okExpiryVoids()), ",", vm.toString(h.okSettles()), ",",
            vm.toString(h.okClaims()), ",", vm.toString(h.okHostClaims()), ",", vm.toString(h.okSweeps()), ",",
            vm.toString(h.okHolds()), ",", vm.toString(h.okReleases())
        );
        vm.writeLine("cache/invariant-stats.csv", row);
    }

    function setUp() public override {
        super.setUp();
        h = new Handler(this, rooms, usdc, relayer, resolver, owner, guardian, host);
        usdc.transferOwnership(address(h)); // the handler mints users' money and stray deposits
        h.init();
        targetContract(address(h));
        bytes4[] memory skip = new bytes4[](1);
        skip[0] = Handler.init.selector;
        excludeSelector(FuzzSelector({addr: address(h), selectors: skip}));
    }

    /// 1. Solvent, and the books add up exactly.
    function invariant_solventAndBooksExact() public view {
        uint256 expected = rooms.treasuryAccruedCents() + rooms.hostBalanceCents(host);
        for (uint256 r; r < h.roomCount(); ++r) {
            bytes32 id = h.roomIds(r);
            RivalyRooms.RoomView memory v = rooms.room(id);
            if (v.lockAt == 0) continue;
            for (uint256 u; u < h.userCount(); ++u) {
                address who = h.users(u);
                RivalyRooms.Position memory p = rooms.position(id, who);
                if (p.status != RivalyRooms.Status.Active) continue;
                expected += v.settled ? rooms.owed(id, who) : p.amountCents;
            }
        }
        assertEq(rooms.liabilitiesCents(), expected, "liabilities");
        assertGe(usdc.balanceOf(address(rooms)), rooms.liabilitiesCents() * UNITS, "solvent");
    }

    /// 2 and 6. Every settled room pays out exactly its pool; fees only on profit, at most 6%.
    function invariant_settledRoomsExact() public view {
        for (uint256 r; r < h.roomCount(); ++r) {
            bytes32 id = h.roomIds(r);
            RivalyRooms.RoomView memory v = rooms.room(id);
            if (!v.settled) continue;
            uint256 pool = uint256(v.yesCents) + v.noCents;
            uint256 unpaid;
            for (uint256 u; u < h.userCount(); ++u) {
                unpaid += rooms.owed(id, h.users(u));
            }
            uint256 fees = uint256(v.rivalyFeeCents) + v.hostFeeCents;
            assertEq(h.paidOut(id) + unpaid + fees, pool, "pool paid exactly");
            uint256 winning = v.outcome == RivalyRooms.Outcome.Yes ? v.yesCents : v.outcome == RivalyRooms.Outcome.No ? v.noCents : 0;
            if (winning == 0) {
                assertEq(fees, 0, "no fee on refunds");
            } else {
                assertLe(fees * 10_000, (pool - winning) * 600, "fees <= 6% of profit");
                assertEq(v.distributableCents + fees, pool, "distributable");
            }
        }
    }

    /// 3. Paid at most once.
    function invariant_paidOnce() public view {
        for (uint256 r; r < h.roomCount(); ++r) {
            for (uint256 u; u < h.userCount(); ++u) {
                assertLe(h.payCount(h.roomIds(r), h.users(u)), 1, "paid once");
            }
        }
    }

    /// 5. Kick-off is a wall; 7. an expired, unresolved room can always be voided.
    function invariant_timeRules() public view {
        assertEq(h.stakesAfterLock(), 0, "no stake after lock");
        assertEq(h.refundsAfterLock(), 0, "no refund after lock");
        assertEq(h.voidExpiredFailures(), 0, "expired rooms voidable");
        assertEq(h.settledInsideWindow(), 0, "no settlement inside the window or a hold");
    }

    /// 8. No path out: every unit minted is with a staker, the host, the treasury or the escrow.
    function invariant_noPathOut() public view {
        uint256 total = usdc.balanceOf(address(rooms)) + usdc.balanceOf(host) + usdc.balanceOf(treasury);
        for (uint256 u; u < h.userCount(); ++u) {
            total += usdc.balanceOf(h.users(u));
        }
        assertEq(total, h.minted(), "no money anywhere else");
        assertEq(usdc.balanceOf(relayer) + usdc.balanceOf(resolver) + usdc.balanceOf(owner), 0, "keys hold nothing");
    }

    /// 10. A room's rules never change after its first stake.
    function invariant_rulesFrozen() public view {
        for (uint256 r; r < h.roomCount(); ++r) {
            bytes32 id = h.roomIds(r);
            RivalyRooms.RoomView memory v = rooms.room(id);
            if (v.lockAt == 0) continue;
            (,,, address hst, uint16 rb, uint16 hb, uint40 la, uint40 ea) = h.termsOf(id);
            assertEq(v.host, hst);
            assertEq(v.rivalyBps, rb);
            assertEq(v.hostBps, hb);
            assertLe(v.lockAt, la); // only ever earlier (closeStakes)
            assertEq(v.expiresAt, ea);
        }
    }
}
