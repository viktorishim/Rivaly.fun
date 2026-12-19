// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import {Base} from "./Base.t.sol";
import {RivalyRooms} from "../src/RivalyRooms.sol";
import {RivalyTransfers} from "../src/RivalyTransfers.sol";
import {TestUSDC} from "../src/TestUSDC.sol";
import {ISignatureTransfer} from "../src/interfaces/ISignatureTransfer.sol";
import {UsdcPermit} from "../src/interfaces/IUsdcPermit.sol";
import {Deploy} from "../script/Deploy.s.sol";

contract FakeSafe {
    address[] internal _owners;
    uint256 public getThreshold;
    address[] internal _modules;

    constructor(address[] memory o, uint256 t) {
        _owners = o;
        getThreshold = t;
    }

    function getOwners() external view returns (address[] memory) {
        return _owners;
    }

    function addModule(address m) external {
        _modules.push(m);
    }

    function getModulesPaginated(address, uint256) external view returns (address[] memory, address) {
        return (_modules, address(1));
    }
}

/// The contracts against the real USDC and Permit2 on Elysium mainnet (a local
/// copy of its state: nothing is sent). Only runs when asked:
///   FORK=1 forge test --match-contract MainnetForkTest
contract MainnetForkTest is Base {
    address internal constant REAL_USDC = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65;
    bool internal on;
    Deploy internal dep;

    function setUp() public override {
        on = vm.envOr("FORK", uint256(0)) == 1;
        if (!on) return;
        vm.createSelectFork("elysium");
        assertEq(block.chainid, 99_901, "Elysium mainnet");
        dep = new Deploy();
        usdc = TestUSDC(REAL_USDC); // only its ERC-20 and permit functions are used
        (host, hostKey) = makeAddrAndKey("fork-host");
        rooms = new RivalyRooms(
            IERC20(REAL_USDC), permit2, owner, relayer, resolver, guardian, treasury, dep.capsFor(true)
        );
        transfers = new RivalyTransfers(IERC20(REAL_USDC), permit2, address(rooms));
        lockAt = uint40(block.timestamp + 1 days);
        expiresAt = lockAt + 14 days;
    }

    modifier forked() {
        if (!on) vm.skip(true);
        _;
    }

    function _funded(string memory n, uint256 dollars) internal returns (User memory u) {
        (u.addr, u.key) = makeAddrAndKey(n);
        deal(REAL_USDC, u.addr, dollars * 1e6);
    }

    function test_fork_tokenIsWhatWeExpect() public forked {
        assertEq(usdc.decimals(), 6);
        assertGt(usdc.totalSupply(), 0);
        assertTrue(IERC20Permit(REAL_USDC).DOMAIN_SEPARATOR() != bytes32(0));
    }

    /// First stake ever with the real permit, then win, fees, host claim and a gasless withdrawal.
    function test_fork_wholeLifeOfARoom() public forked {
        bytes32 id = roomId(1);
        User memory a = _funded("fork-a", 100);
        User memory b = _funded("fork-b", 100);
        _firstStake(a, id, 1, 2_000);
        _firstStake(b, id, 2, 1_000);
        assertEq(bal(address(rooms)), 3_000 * UNITS);

        finish(id, RivalyRooms.Outcome.Yes);
        assertEq(rooms.claim(id, a.addr), 2_950);
        vm.startPrank(relayer);
        assertEq(rooms.claimHostFees(host), 20);
        assertEq(rooms.collectTreasury(), 30);
        vm.stopPrank();
        assertEq(bal(address(rooms)), 0);
        assertEq(rooms.liabilitiesCents(), 0);

        address dest = makeAddr("fork-dest");
        ISignatureTransfer.PermitTransferFrom memory p = ISignatureTransfer.PermitTransferFrom({
            permitted: ISignatureTransfer.TokenPermissions({token: REAL_USDC, amount: 50e6}),
            nonce: nonceCounter++,
            deadline: block.timestamp + 1 hours
        });
        bytes memory sig = signWitness(
            a.key, p, address(transfers), keccak256(abi.encode(transfers.SEND_TYPEHASH(), dest)), transfers.SEND_WITNESS_TYPE()
        );
        transfers.send(p, a.addr, dest, sig);
        assertEq(bal(dest), 50e6);
    }

    function test_fork_mainnetCapsHold() public forked {
        bytes32 id = roomId(2);
        User memory a = _funded("fork-rich", 1_000);
        Signed memory st = signStake(a, terms(id, 1, 10_001));
        vm.prank(relayer);
        vm.expectRevert(RivalyRooms.StakeOutOfRange.selector);
        rooms.stake(st.s, a.addr, st.permit, st.sig);
        _firstStake(a, id, 1, 10_000);
    }

    function _firstStake(User memory u, bytes32 id, uint8 side, uint64 cents) internal {
        UsdcPermit memory p = usdcPermit(u, type(uint256).max, block.timestamp + 1 hours);
        Signed memory st = signStake(u, terms(id, side, cents));
        vm.prank(relayer);
        rooms.stakeWithUsdcPermit(st.s, u.addr, st.permit, st.sig, p);
    }
}

/// The deploy script's mainnet rules.
contract DeployRulesTest is Base {
    Deploy internal dep;

    function setUp() public override {
        super.setUp();
        dep = new Deploy();
    }

    function _safe(uint256 n, uint256 t, address extra) internal returns (address) {
        address[] memory o = new address[](n);
        for (uint256 i; i < n; ++i) {
            o[i] = i == 0 && extra != address(0) ? extra : makeAddr(string.concat("signer", vm.toString(i)));
        }
        return address(new FakeSafe(o, t));
    }

    function test_mainnet_acceptsTwoOfThree() public {
        dep.checkMainnet(_safe(3, 2, address(0)), relayer, resolver, guardian, treasury);
    }

    function test_mainnet_refusesUnsafeOwners() public {
        vm.expectRevert("OWNER must be a Safe, not a plain wallet");
        dep.checkMainnet(owner, relayer, resolver, guardian, treasury);
        address one = _safe(3, 1, address(0));
        vm.expectRevert("the Safe needs 2 or more approvals and a spare signer");
        dep.checkMainnet(one, relayer, resolver, guardian, treasury);
        address noSpare = _safe(2, 2, address(0));
        vm.expectRevert("the Safe needs 2 or more approvals and a spare signer");
        dep.checkMainnet(noSpare, relayer, resolver, guardian, treasury);
        address hot = _safe(3, 2, resolver);
        vm.expectRevert("a server key can't be a Safe signer");
        dep.checkMainnet(hot, relayer, resolver, guardian, treasury);
        address good = _safe(3, 2, address(0));
        vm.expectRevert("the treasury can't be a server key");
        dep.checkMainnet(good, relayer, resolver, guardian, relayer);
        FakeSafe(good).addModule(makeAddr("module"));
        vm.expectRevert("the Safe has a module that can skip its signers");
        dep.checkMainnet(good, relayer, resolver, guardian, treasury);
    }

    function test_mainnet_caps() public view {
        RivalyRooms.Caps memory c = dep.capsFor(true);
        assertEq(c.maxStakeCents, 100 * 100);
        assertEq(c.maxPoolCents, 2_000 * 100);
        assertEq(c.maxTotalHeldCents, 20_000 * 100);
    }
}
