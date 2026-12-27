// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Base} from "./Base.t.sol";
import {RivalyTips} from "../src/RivalyTips.sol";
import {ISignatureTransfer} from "../src/interfaces/ISignatureTransfer.sol";
import {IBatchSignatureTransfer} from "../src/interfaces/IBatchSignatureTransfer.sol";
import {UsdcPermit} from "../src/interfaces/IUsdcPermit.sol";

/// Tips against the real Permit2 bytecode: who gets paid, what the signature
/// covers, and everything that has to be refused.
contract RivalyTipsTest is Base {
    bytes4 internal constant INVALID_SIGNER = bytes4(keccak256("InvalidSigner()"));
    bytes4 internal constant INVALID_NONCE = bytes4(keccak256("InvalidNonce()"));
    string internal constant BATCH_PREFIX =
        "PermitBatchWitnessTransferFrom(TokenPermissions[] permitted,address spender,uint256 nonce,uint256 deadline,";

    RivalyTips internal tips;
    User internal alice;
    address internal bob = makeAddr("bob");

    function setUp() public override {
        super.setUp();
        tips = new RivalyTips(IERC20(address(usdc)), IBatchSignatureTransfer(PERMIT2_ADDR), address(rooms), treasury);
        alice = user("alice", 100);
    }

    function make(address from, address to, uint256 amount, uint256 fee, uint256 nonce) internal view returns (RivalyTips.Tip memory) {
        return RivalyTips.Tip({from: from, to: to, amount: amount, fee: fee, nonce: nonce, deadline: block.timestamp + 10 minutes});
    }

    function sign(User memory u, RivalyTips.Tip memory t, address spender) internal view returns (bytes memory) {
        bytes32[2] memory lines = [
            keccak256(abi.encode(TOKEN_PERMISSIONS_TYPEHASH, address(usdc), t.amount)),
            keccak256(abi.encode(TOKEN_PERMISSIONS_TYPEHASH, address(usdc), t.fee))
        ];
        bytes32 witness = keccak256(abi.encode(tips.TIP_TYPEHASH(), t.from, t.to, t.amount, t.fee));
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256(abi.encodePacked(BATCH_PREFIX, tips.TIP_WITNESS_TYPE())),
                keccak256(abi.encodePacked(lines[0], lines[1])),
                spender,
                t.nonce,
                t.deadline,
                witness
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(u.key, keccak256(abi.encodePacked("\x19\x01", permit2.DOMAIN_SEPARATOR(), structHash)));
        return abi.encodePacked(r, s, v);
    }

    function test_constructor() public {
        assertEq(tips.TREASURY(), treasury);
        assertEq(tips.ROOMS(), address(rooms));
        IERC20 token = IERC20(address(usdc));
        IBatchSignatureTransfer p2 = IBatchSignatureTransfer(PERMIT2_ADDR);
        vm.expectRevert(RivalyTips.BadAddress.selector);
        new RivalyTips(token, p2, address(rooms), address(0));
        vm.expectRevert(RivalyTips.BadAddress.selector);
        new RivalyTips(token, p2, address(rooms), address(rooms));
        vm.expectRevert(RivalyTips.BadAddress.selector);
        new RivalyTips(token, p2, makeAddr("nocode"), treasury);
        vm.expectRevert(RivalyTips.BadAddress.selector);
        new RivalyTips(IERC20(makeAddr("nocode")), p2, address(rooms), treasury);
        vm.expectRevert(RivalyTips.BadAddress.selector);
        new RivalyTips(token, IBatchSignatureTransfer(makeAddr("nocode")), address(rooms), treasury);
    }

    function test_constructor_refusesATreasuryThatCantSpend() public {
        IERC20 token = IERC20(address(usdc));
        IBatchSignatureTransfer p2 = IBatchSignatureTransfer(PERMIT2_ADDR);
        vm.expectRevert(RivalyTips.BadAddress.selector);
        new RivalyTips(token, p2, address(rooms), address(usdc));
        vm.expectRevert(RivalyTips.BadAddress.selector);
        new RivalyTips(token, p2, address(rooms), PERMIT2_ADDR);
    }

    /// Its own call, so ten thousand of them don't pile up in one memory.
    function sendOne(User calldata u, uint256 cents) external {
        RivalyTips.Tip memory t = make(u.addr, bob, cents * 1e4, cents * 2 / 100 * 1e4, cents);
        tips.tip(t, sign(u, t, address(tips)));
    }

    /// The app charges 2% rounded down to the cent; every amount it allows is under the cap.
    function test_everyAppAmountFitsTheCap() public {
        User memory rich = user("rich", 1_000_000);
        for (uint256 cents = 100; cents <= 10_000; ++cents) {
            this.sendOne(rich, cents);
        }
        assertEq(bal(bob), 9_901 * 5_050 * 1e4);
    }

    function test_tip_paysThePersonAndTheFee() public {
        RivalyTips.Tip memory t = make(alice.addr, bob, 5e6, 1e5, 1);
        bytes memory sig = sign(alice, t, address(tips));
        vm.expectEmit(address(tips));
        emit RivalyTips.Tipped(alice.addr, bob, 5e6, 1e5, 1);
        vm.prank(relayer);
        tips.tip(t, sig);
        assertEq(bal(bob), 5e6);
        assertEq(bal(treasury), 1e5);
        assertEq(bal(alice.addr), 100e6 - 5.1e6);
        assertEq(bal(address(tips)), 0);
    }

    function testFuzz_tip_everyUnitIsAccountedFor(uint256 amount, uint256 bps, uint256 nonce) public {
        amount = bound(amount, 1, 95e6);
        uint256 fee = amount * bound(bps, 0, 500) / 10_000;
        RivalyTips.Tip memory t = make(alice.addr, bob, amount, fee, nonce);
        tips.tip(t, sign(alice, t, address(tips)));
        assertEq(bal(bob), amount);
        assertEq(bal(treasury), fee);
        assertEq(bal(alice.addr) + amount + fee, 100e6);
        assertEq(bal(address(tips)), 0);
    }

    function testFuzz_feeCap(uint256 amount, uint256 fee) public {
        amount = bound(amount, 1, type(uint256).max / 500);
        uint256 most = amount * 500 / 10_000;
        fee = bound(fee, most + 1, type(uint256).max);
        vm.expectRevert(RivalyTips.FeeTooHigh.selector);
        tips.tip(make(alice.addr, bob, amount, fee, 1), "");
    }

    function test_feeCap_hugeAmountCantOverflowPastIt() public {
        vm.expectRevert(RivalyTips.FeeTooHigh.selector);
        tips.tip(make(alice.addr, bob, type(uint256).max, type(uint256).max, 1), "");
    }

    function test_nothingSignedCanBeChanged() public {
        RivalyTips.Tip memory t = make(alice.addr, bob, 5e6, 1e5, 1);
        bytes memory sig = sign(alice, t, address(tips));
        for (uint256 i; i < 5; ++i) {
            RivalyTips.Tip memory x = make(alice.addr, bob, 5e6, 1e5, 1);
            if (i == 0) x.to = makeAddr("thief");
            if (i == 1) x.amount = 6e6;
            if (i == 2) x.fee = 2e5;
            if (i == 3) x.nonce = 2;
            if (i == 4) x.deadline += 1;
            vm.expectRevert(INVALID_SIGNER);
            tips.tip(x, sig);
        }
        assertEq(bal(alice.addr), 100e6);
    }

    function test_someoneElsesSignature() public {
        User memory mallory = user("mallory", 1);
        RivalyTips.Tip memory t = make(alice.addr, mallory.addr, 5e6, 1e5, 1);
        bytes memory sig = sign(mallory, t, address(tips));
        vm.expectRevert(INVALID_SIGNER);
        tips.tip(t, sig);
    }

    function test_onlyOnce() public {
        RivalyTips.Tip memory t = make(alice.addr, bob, 5e6, 1e5, 1);
        bytes memory sig = sign(alice, t, address(tips));
        tips.tip(t, sig);
        vm.expectRevert(INVALID_NONCE);
        tips.tip(t, sig);
        assertEq(bal(bob), 5e6);
    }

    function test_tooLate() public {
        RivalyTips.Tip memory t = make(alice.addr, bob, 5e6, 1e5, 1);
        bytes memory sig = sign(alice, t, address(tips));
        vm.warp(t.deadline + 1);
        vm.expectRevert(abi.encodeWithSignature("SignatureExpired(uint256)", t.deadline));
        tips.tip(t, sig);
    }

    /// Enough for the tip but not the fee: neither is paid.
    function test_allOrNothing() public {
        User memory poor = user("poor", 5);
        RivalyTips.Tip memory t = make(poor.addr, bob, 5e6, 1e5, 1);
        bytes memory sig = sign(poor, t, address(tips));
        vm.expectRevert();
        tips.tip(t, sig);
        assertEq(bal(poor.addr), 5e6);
        assertEq(bal(bob), 0);
        assertEq(bal(treasury), 0);
    }

    function test_badDestinations() public {
        address[6] memory bad = [address(0), alice.addr, address(tips), address(rooms), address(usdc), PERMIT2_ADDR];
        for (uint256 i; i < bad.length; ++i) {
            RivalyTips.Tip memory t = make(alice.addr, bad[i], 5e6, 1e5, 1);
            bytes memory sig = sign(alice, t, address(tips));
            vm.expectRevert(RivalyTips.BadAddress.selector);
            tips.tip(t, sig);
        }
        vm.expectRevert(RivalyTips.BadAmount.selector);
        tips.tip(make(alice.addr, bob, 0, 0, 1), "");
    }

    /// A signature for a withdrawal, or for another copy of this contract, doesn't work here.
    function test_otherSignaturesDontWork() public {
        RivalyTips other = new RivalyTips(IERC20(address(usdc)), IBatchSignatureTransfer(PERMIT2_ADDR), address(rooms), makeAddr("elsewhere"));
        RivalyTips.Tip memory t = make(alice.addr, bob, 5e6, 1e5, 1);
        bytes memory sig = sign(alice, t, address(tips));
        vm.expectRevert(INVALID_SIGNER);
        other.tip(t, sig);

        ISignatureTransfer.PermitTransferFrom memory p = ISignatureTransfer.PermitTransferFrom({
            permitted: ISignatureTransfer.TokenPermissions({token: address(usdc), amount: 5e6}),
            nonce: 1,
            deadline: t.deadline
        });
        bytes memory send =
            signWitness(alice.key, p, address(transfers), keccak256(abi.encode(transfers.SEND_TYPEHASH(), bob)), transfers.SEND_WITNESS_TYPE());
        vm.expectRevert(INVALID_SIGNER);
        tips.tip(t, send);
        // And a tip's signature can't be used as a withdrawal.
        vm.expectRevert(INVALID_SIGNER);
        transfers.send(p, alice.addr, bob, sig);
    }

    function test_firstPayment_withUsdcPermit() public {
        User memory fresh = freshUser("fresh", 50);
        RivalyTips.Tip memory t = make(fresh.addr, bob, 10e6, 2e5, 1);
        bytes memory sig = sign(fresh, t, address(tips));
        UsdcPermit memory up = usdcPermit(fresh, type(uint256).max, block.timestamp + 1 hours);
        tips.tipWithUsdcPermit(t, sig, up);
        assertEq(bal(bob), 10e6);
        assertEq(bal(treasury), 2e5);
    }

    function test_firstPayment_permitAlreadyUsedBySomeoneElse() public {
        User memory fresh = freshUser("fresh", 50);
        RivalyTips.Tip memory t = make(fresh.addr, bob, 10e6, 2e5, 1);
        bytes memory sig = sign(fresh, t, address(tips));
        UsdcPermit memory up = usdcPermit(fresh, type(uint256).max, block.timestamp + 1 hours);
        usdc.permit(fresh.addr, PERMIT2_ADDR, up.value, up.deadline, up.v, up.r, up.s);
        tips.tipWithUsdcPermit(t, sig, up);
        assertEq(bal(bob), 10e6);
    }
}
