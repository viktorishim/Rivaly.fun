// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Base} from "./Base.t.sol";
import {TipSigner} from "./TipsAttacks.t.sol";
import {DeployTips} from "../script/DeployTips.s.sol";
import {RivalyRooms} from "../src/RivalyRooms.sol";
import {RivalyTips} from "../src/RivalyTips.sol";
import {TestUSDC} from "../src/TestUSDC.sol";
import {UsdcPermit} from "../src/interfaces/IUsdcPermit.sol";

/// Tips against the real USDC, Permit2 and RivalyRooms on Elysium mainnet (a
/// local copy of its state: nothing is sent). Only runs when asked:
///   FORK=1 forge test --match-contract TipsForkTest
contract TipsForkTest is Base {
    address internal constant REAL_USDC = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65;
    address internal constant REAL_ROOMS = 0x926A1a138Ac84c3925b6f345aD7B1Cdd09a82a22;
    bool internal on;
    RivalyTips internal tips;
    address internal safe;
    User internal a;
    address internal bob = makeAddr("fork-bob");

    function setUp() public override {
        on = vm.envOr("FORK", uint256(0)) == 1;
        if (!on) return;
        vm.createSelectFork("elysium");
        vm.setEnv("ROOMS", vm.toString(REAL_ROOMS));
        tips = new DeployTips().run(); // the real deploy script
        usdc = TestUSDC(REAL_USDC);
        safe = RivalyRooms(REAL_ROOMS).treasury();
        (a.addr, a.key) = makeAddrAndKey("fork-tipper");
        deal(REAL_USDC, a.addr, 200e6);
    }

    modifier forked() {
        if (!on) vm.skip(true);
        _;
    }

    function _send(uint256 amount, uint256 fee, uint256 nonce, bool first) internal {
        RivalyTips.Tip memory t = RivalyTips.Tip(a.addr, bob, amount, fee, nonce, block.timestamp + 10 minutes);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(a.key, TipSigner.digest(tips, t));
        bytes memory sig = abi.encodePacked(r, s, v);
        if (first) {
            UsdcPermit memory p = usdcPermit(a, type(uint256).max, block.timestamp + 1 hours);
            tips.tipWithUsdcPermit(t, sig, p);
        } else {
            tips.tip(t, sig);
        }
    }

    function test_fork_deployScriptPointsAtTheRealThings() public forked {
        assertEq(block.chainid, 99_901);
        assertEq(address(tips.USDC()), REAL_USDC);
        assertEq(address(tips.PERMIT2()), PERMIT2_ADDR);
        assertEq(tips.ROOMS(), REAL_ROOMS);
        assertEq(tips.TREASURY(), safe);
        assertGt(safe.code.length, 0, "the treasury is the Safe");
    }

    /// The first tip carries the real USDC permit; the next needs one signature.
    function test_fork_firstTipThenAnother() public forked {
        uint256 before = bal(safe);
        _send(5e6, 1e5, 1, true);
        _send(100e6, 2e6, 2, false);
        assertEq(bal(bob), 105e6);
        assertEq(bal(safe) - before, 21e5);
        assertEq(bal(a.addr), 200e6 - 105e6 - 21e5);
        assertEq(bal(address(tips)), 0);
    }

    function test_fork_moreThanTheBalancePaysNobody() public forked {
        _send(1e6, 0, 1, true);
        uint256 before = bal(safe);
        vm.expectRevert();
        this.sendOver();
        assertEq(bal(bob), 1e6);
        assertEq(bal(safe), before);
    }

    function sendOver() external {
        _send(199e6, 398e4, 2, false); // the tip is there, the fee isn't
    }
}
