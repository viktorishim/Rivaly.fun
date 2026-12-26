// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Base} from "./Base.t.sol";
import {RivalyRooms} from "../src/RivalyRooms.sol";
import {RivalyTips} from "../src/RivalyTips.sol";
import {TestUSDC} from "../src/TestUSDC.sol";
import {ISignatureTransfer} from "../src/interfaces/ISignatureTransfer.sol";
import {IBatchSignatureTransfer} from "../src/interfaces/IBatchSignatureTransfer.sol";
import {UsdcPermit} from "../src/interfaces/IUsdcPermit.sol";

/// Signs a tip exactly as a user's wallet does, for any token and contract.
library TipSigner {
    bytes32 internal constant PERMISSIONS = keccak256("TokenPermissions(address token,uint256 amount)");
    string internal constant BATCH = "PermitBatchWitnessTransferFrom(TokenPermissions[] permitted,address spender,uint256 nonce,uint256 deadline,";

    function digest(RivalyTips tips, RivalyTips.Tip memory t) internal view returns (bytes32) {
        address token = address(tips.USDC());
        bytes32 lines = keccak256(
            abi.encodePacked(
                keccak256(abi.encode(PERMISSIONS, token, t.amount)), keccak256(abi.encode(PERMISSIONS, token, t.fee))
            )
        );
        bytes32 witness = keccak256(abi.encode(tips.TIP_TYPEHASH(), t.from, t.to, t.amount, t.fee));
        bytes32 typeHash = keccak256(abi.encodePacked(BATCH, tips.TIP_WITNESS_TYPE()));
        bytes32 s = keccak256(abi.encode(typeHash, lines, address(tips), t.nonce, t.deadline, witness));
        return keccak256(
            abi.encodePacked("\x19\x01", ISignatureTransfer(address(tips.PERMIT2())).DOMAIN_SEPARATOR(), s)
        );
    }
}

/// A token that calls back into the tip contract in the middle of a payment.
contract CallbackToken is ERC20 {
    address public target;
    bytes public data;
    bool public reentered;
    bool public worked;

    constructor() ERC20("Evil", "EVIL") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function arm(address t, bytes calldata d) external {
        (target, data) = (t, d);
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (target != address(0) && !reentered) {
            reentered = true;
            (worked,) = target.call(data);
        }
    }
}

/// A wallet that is a contract and says yes to every signature.
contract YesWallet {
    function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
        return 0x1626ba7e;
    }
}

/// A wallet that accepts its owner's signature without tying it to itself.
contract OwnedWallet {
    address internal immutable OWNER;

    constructor(address o) {
        OWNER = o;
    }

    function isValidSignature(bytes32 hash, bytes calldata sig) external view returns (bytes4) {
        address signer = ecrecover(hash, uint8(sig[64]), bytes32(sig[0:32]), bytes32(sig[32:64]));
        return signer == OWNER ? bytes4(0x1626ba7e) : bytes4(0);
    }
}

/// What a thief holding Rivaly's relayer key, or a hostile token or wallet, could try.
contract TipsAttacksTest is Base {
    RivalyTips internal tips;
    User internal alice;
    address internal bob = makeAddr("bob");
    address internal thief = makeAddr("thief");

    function setUp() public override {
        super.setUp();
        tips = new RivalyTips(IERC20(address(usdc)), IBatchSignatureTransfer(PERMIT2_ADDR), address(rooms), treasury);
        alice = user("alice", 1_000);
    }

    function _tip(address from, address to, uint256 amount, uint256 fee, uint256 nonce) internal view returns (RivalyTips.Tip memory) {
        return RivalyTips.Tip(from, to, amount, fee, nonce, block.timestamp + 10 minutes);
    }

    function _sign(RivalyTips c, uint256 key, RivalyTips.Tip memory t) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, TipSigner.digest(c, t));
        return abi.encodePacked(r, s, v);
    }

    /// The relayer's key alone moves nothing: any changed field breaks the signature.
    function testFuzz_stolenRelayer_cannotChangeOneField(uint8 field, uint256 value) public {
        RivalyTips.Tip memory t = _tip(alice.addr, bob, 5e6, 1e5, 7);
        bytes memory sig = _sign(tips, alice.key, t);
        bytes32 was = keccak256(abi.encode(t));
        field = field % 6;
        if (field == 0) t.from = address(uint160(value));
        else if (field == 1) t.to = address(uint160(value));
        else if (field == 2) t.amount = value;
        else if (field == 3) t.fee = value;
        else if (field == 4) t.nonce = value;
        else t.deadline = value;
        vm.assume(keccak256(abi.encode(t)) != was);
        vm.prank(relayer);
        vm.expectRevert();
        tips.tip(t, sig);
        assertEq(bal(alice.addr), 1_000e6);
    }

    function test_stolenRelayer_cannotTipWithoutASignature() public {
        RivalyTips.Tip memory t = _tip(alice.addr, thief, 100e6, 0, 1);
        vm.startPrank(relayer);
        vm.expectRevert();
        tips.tip(t, "");
        vm.expectRevert();
        tips.tip(t, new bytes(65));
        vm.stopPrank();
        assertEq(bal(thief), 0);
    }

    /// Taking the tip message straight to Permit2, round our contract, gets nothing.
    function test_signatureIsUselessOutsideOurContract() public {
        RivalyTips.Tip memory t = _tip(alice.addr, bob, 5e6, 1e5, 1);
        bytes memory sig = _sign(tips, alice.key, t);
        ISignatureTransfer.TokenPermissions[] memory p = new ISignatureTransfer.TokenPermissions[](2);
        p[0] = ISignatureTransfer.TokenPermissions(address(usdc), t.amount);
        p[1] = ISignatureTransfer.TokenPermissions(address(usdc), t.fee);
        ISignatureTransfer.SignatureTransferDetails[] memory d = new ISignatureTransfer.SignatureTransferDetails[](2);
        d[0] = ISignatureTransfer.SignatureTransferDetails(thief, t.amount);
        d[1] = ISignatureTransfer.SignatureTransferDetails(thief, t.fee);
        bytes32 witness = keccak256(abi.encode(tips.TIP_TYPEHASH(), t.from, t.to, t.amount, t.fee));
        string memory kind = tips.TIP_WITNESS_TYPE();
        vm.prank(thief);
        vm.expectRevert(bytes4(keccak256("InvalidSigner()")));
        IBatchSignatureTransfer(PERMIT2_ADDR).permitWitnessTransferFrom(
            IBatchSignatureTransfer.PermitBatchTransferFrom(p, t.nonce, t.deadline), d, alice.addr, witness, kind, sig
        );
    }

    /// Sending the same tip again from inside its own payment is refused, and everyone is paid once.
    function test_callbackToken_cannotPayTwice() public {
        CallbackToken evil = new CallbackToken();
        RivalyTips c = new RivalyTips(IERC20(address(evil)), IBatchSignatureTransfer(PERMIT2_ADDR), address(rooms), treasury);
        evil.mint(alice.addr, 100e6);
        vm.prank(alice.addr);
        evil.approve(PERMIT2_ADDR, type(uint256).max);
        RivalyTips.Tip memory t = _tip(alice.addr, bob, 5e6, 1e5, 1);
        bytes memory sig = _sign(c, alice.key, t);
        evil.arm(address(c), abi.encodeCall(RivalyTips.tip, (t, sig)));
        c.tip(t, sig);
        assertTrue(evil.reentered());
        assertFalse(evil.worked());
        assertEq(evil.balanceOf(bob), 5e6);
        assertEq(evil.balanceOf(treasury), 1e5);
        assertEq(evil.balanceOf(address(c)), 0);
    }

    /// A wallet that approves anything can only lose its own money.
    function test_contractWallet_onlySpendsItsOwn() public {
        YesWallet w = new YesWallet();
        usdc.mint(address(w), 10e6);
        vm.prank(address(w));
        usdc.approve(PERMIT2_ADDR, type(uint256).max);
        tips.tip(_tip(address(w), bob, 5e6, 1e5, 1), "x");
        assertEq(bal(bob), 5e6);
        vm.expectRevert();
        tips.tip(_tip(alice.addr, bob, 5e6, 1e5, 1), "x");
        assertEq(bal(alice.addr), 1_000e6);
    }

    /// Someone whose key also controls a contract wallet: a tip from one never also pays from the other.
    function test_oneSignature_neverWorksOnASecondWallet() public {
        OwnedWallet w = new OwnedWallet(alice.addr);
        usdc.mint(address(w), 10e6);
        vm.prank(address(w));
        usdc.approve(PERMIT2_ADDR, type(uint256).max);
        RivalyTips.Tip memory t = _tip(alice.addr, bob, 5e6, 1e5, 1);
        bytes memory sig = _sign(tips, alice.key, t);
        tips.tip(t, sig);
        t.from = address(w);
        vm.prank(bob);
        vm.expectRevert();
        tips.tip(t, sig);
        assertEq(bal(bob), 5e6);
        // The wallet's own tip works.
        tips.tip(t, _sign(tips, alice.key, t));
        assertEq(bal(bob), 10e6);
    }

    /// Stray money can't be picked up by a tip, and the contract never gains an allowance.
    function test_strayMoneyStaysPut() public {
        usdc.mint(address(tips), 50e6);
        RivalyTips.Tip memory t = _tip(alice.addr, bob, 5e6, 1e5, 1);
        tips.tip(t, _sign(tips, alice.key, t));
        assertEq(bal(address(tips)), 50e6);
        assertEq(usdc.allowance(alice.addr, address(tips)), 0);
    }

    /// A broken one-time permit never lets a tip through by itself.
    function test_badPermit_doesNotPay() public {
        User memory fresh = freshUser("fresh", 50);
        RivalyTips.Tip memory t = _tip(fresh.addr, bob, 5e6, 1e5, 1);
        bytes memory sig = _sign(tips, fresh.key, t);
        UsdcPermit memory p = usdcPermit(fresh, type(uint256).max, block.timestamp + 1 hours);
        p.r = bytes32(uint256(p.r) ^ 1);
        vm.expectRevert();
        tips.tipWithUsdcPermit(t, sig, p);
        assertEq(bal(bob), 0);
    }
}

/// Random people sending random tips: good ones, repeats, changed and expired ones.
contract TipsHandler is Test {
    RivalyTips internal tips;
    TestUSDC internal usdc;
    address internal treasury;
    uint256[4] internal keys;
    address[4] public people;
    uint256 internal nonce;
    RivalyTips.Tip[] internal sent;
    bytes[] internal sigs;

    mapping(address => uint256) public minted;
    mapping(address => uint256) public paidOut;
    mapping(address => uint256) public paidIn;
    uint256 public fees;
    uint256 public stray;
    uint256 public good;
    uint256 public refused;
    uint256 public wronglyAccepted;

    constructor(RivalyTips t, TestUSDC u, address tr, address permit2) {
        (tips, usdc, treasury) = (t, u, tr);
        for (uint256 i; i < 4; ++i) {
            (people[i], keys[i]) = makeAddrAndKey(string.concat("tipper", vm.toString(i)));
            vm.prank(people[i]);
            u.approve(permit2, type(uint256).max);
        }
    }

    function fund(uint256 who, uint256 amount) external {
        address p = people[who % 4];
        amount = bound(amount, 1, 1_000e6);
        usdc.mint(p, amount);
        minted[p] += amount;
    }

    function donate(uint256 amount) external {
        amount = bound(amount, 1, 10e6);
        usdc.mint(address(tips), amount);
        stray += amount;
    }

    function warp(uint256 s) external {
        vm.warp(block.timestamp + bound(s, 1, 1 days));
    }

    function tip(uint256 a, uint256 b, uint256 amount, uint256 fee) external {
        uint256 from = a % 4;
        uint256 to = (from + 1 + b % 3) % 4;
        if (usdc.balanceOf(people[from]) < 2) return;
        amount = bound(amount, 1, usdc.balanceOf(people[from]));
        fee = bound(fee, 0, amount * 500 / 10_000);
        RivalyTips.Tip memory t = RivalyTips.Tip(people[from], people[to], amount, fee, nonce++, block.timestamp + 10 minutes);
        bytes memory sig = _sign(keys[from], t);
        bool affordable = amount + fee <= usdc.balanceOf(t.from);
        try tips.tip(t, sig) {
            if (!affordable) wronglyAccepted++;
            paidOut[t.from] += amount + fee;
            paidIn[t.to] += amount;
            fees += fee;
            good++;
            sent.push(t);
            sigs.push(sig);
        } catch {
            if (affordable) wronglyAccepted++; // a good tip refused is just as wrong
            refused++;
        }
    }

    function replay(uint256 i) external {
        if (sent.length == 0) return;
        i = i % sent.length;
        _mustFail(sent[i], sigs[i]);
    }

    function tamper(uint256 a, uint256 extra) external {
        uint256 from = a % 4;
        RivalyTips.Tip memory t = RivalyTips.Tip(people[from], people[(from + 1) % 4], 1e6, 0, nonce++, block.timestamp + 10 minutes);
        bytes memory sig = _sign(keys[from], t);
        t.amount += bound(extra, 1, 1e12);
        _mustFail(t, sig);
    }

    function overcharge(uint256 a, uint256 amount) external {
        uint256 from = a % 4;
        amount = bound(amount, 1, 100e6);
        RivalyTips.Tip memory t =
            RivalyTips.Tip(people[from], people[(from + 1) % 4], amount, amount * 500 / 10_000 + 1, nonce++, block.timestamp + 10 minutes);
        _mustFail(t, _sign(keys[from], t));
    }

    function expired(uint256 a) external {
        uint256 from = a % 4;
        RivalyTips.Tip memory t = RivalyTips.Tip(people[from], people[(from + 1) % 4], 1, 0, nonce++, block.timestamp - 1);
        _mustFail(t, _sign(keys[from], t));
    }

    function _mustFail(RivalyTips.Tip memory t, bytes memory sig) internal {
        try tips.tip(t, sig) {
            wronglyAccepted++;
        } catch {
            refused++;
        }
    }

    function _sign(uint256 key, RivalyTips.Tip memory t) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, TipSigner.digest(tips, t));
        return abi.encodePacked(r, s, v);
    }
}

contract TipsInvariantsTest is Base {
    RivalyTips internal tips;
    TipsHandler internal h;

    function setUp() public override {
        super.setUp();
        tips = new RivalyTips(IERC20(address(usdc)), IBatchSignatureTransfer(PERMIT2_ADDR), address(rooms), treasury);
        h = new TipsHandler(tips, usdc, treasury, PERMIT2_ADDR);
        usdc.transferOwnership(address(h));
        targetContract(address(h));
    }

    /// Everyone holds exactly what they were given, plus tips in, minus tips and fees out.
    function invariant_everyCentIsWhereItShouldBe() public view {
        for (uint256 i; i < 4; ++i) {
            address p = h.people(i);
            assertEq(bal(p), h.minted(p) + h.paidIn(p) - h.paidOut(p));
        }
        assertEq(bal(treasury), h.fees());
        assertEq(bal(address(tips)), h.stray(), "the contract keeps nothing of a tip");
        assertEq(h.wronglyAccepted(), 0, "only good tips go through, and every good one does");
    }

    /// A pass over runs that did nothing would prove nothing.
    function afterInvariant() external view {
        assertGt(h.good() + h.refused(), 0);
    }
}
