// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {RivalyRooms} from "../src/RivalyRooms.sol";
import {RivalyTransfers} from "../src/RivalyTransfers.sol";
import {TestUSDC} from "../src/TestUSDC.sol";
import {ISignatureTransfer} from "../src/interfaces/ISignatureTransfer.sol";

interface ISafe {
    function getThreshold() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
    function getModulesPaginated(address start, uint256 pageSize) external view returns (address[] memory, address);
}

/// Deploys Rivaly's contracts. Two chains only, each with its own rules; any
/// other chain is refused.
///
/// Env: RELAYER, RESOLVER, GUARDIAN, TREASURY   addresses (required)
///   Testnet (99801): USDC optional; unset deploys Test USDC. The broadcaster is the owner.
///   Mainnet (99901): OWNER required and must be a Safe needing at least 2 signers.
///                    The Safe owns the contract from its first block, so the
///                    deployer key never has any power. USDC is fixed below.
contract Deploy is Script {
    address internal constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    uint256 internal constant TESTNET = 99_801;
    uint256 internal constant MAINNET = 99_901;
    /// Elysium's USDC, bridged from Circle's USDC on HyperEVM (read from the chain 2026-12-07).
    address internal constant MAINNET_USDC = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65;

    function run() external returns (RivalyRooms rooms, RivalyTransfers transfers) {
        require(block.chainid == TESTNET || block.chainid == MAINNET, "not an Elysium chain");
        require(PERMIT2.code.length > 0, "Permit2 missing on this chain");
        bool mainnet = block.chainid == MAINNET;

        address relayer = vm.envAddress("RELAYER");
        address resolver = vm.envAddress("RESOLVER");
        address guardian = vm.envAddress("GUARDIAN");
        address treasury = vm.envAddress("TREASURY");
        address owner = mainnet ? vm.envAddress("OWNER") : msg.sender;
        address usdc = mainnet ? MAINNET_USDC : vm.envOr("USDC", address(0));
        if (mainnet) checkMainnet(owner, relayer, resolver, guardian, treasury);

        vm.startBroadcast();
        if (usdc == address(0)) usdc = address(new TestUSDC(owner)); // testnet only: mainnet's is fixed
        rooms = new RivalyRooms(
            IERC20(usdc), ISignatureTransfer(PERMIT2), owner, relayer, resolver, guardian, treasury, capsFor(mainnet)
        );
        transfers = new RivalyTransfers(IERC20(usdc), ISignatureTransfer(PERMIT2), address(rooms));
        vm.stopBroadcast();

        console.log("chain", block.chainid);
        console.log("owner", owner);
        console.log("guardian", guardian);
        console.log("USDC", usdc);
        console.log("RivalyRooms", address(rooms));
        console.log("RivalyTransfers", address(transfers));
    }

    /// Mainnet opens with low limits: $1-$100 a stake, $2,000 a room,
    /// $20,000 held in all. Testnet matches the app (SPEC §3).
    function capsFor(bool mainnet) public pure returns (RivalyRooms.Caps memory) {
        return mainnet
            ? RivalyRooms.Caps({minStakeCents: 100, maxStakeCents: 10_000, maxPoolCents: 200_000, maxTotalHeldCents: 2_000_000})
            : RivalyRooms.Caps({
                minStakeCents: 100,
                maxStakeCents: 100_000_000,
                maxPoolCents: 10_000_000_000,
                maxTotalHeldCents: type(uint64).max
            });
    }

    function checkMainnet(address owner, address relayer, address resolver, address guardian, address treasury) public view {
        require(owner.code.length > 0, "OWNER must be a Safe, not a plain wallet");
        uint256 signers = ISafe(owner).getOwners().length;
        uint256 threshold = ISafe(owner).getThreshold();
        require(threshold >= 2 && signers > threshold, "the Safe needs 2 or more approvals and a spare signer");
        address[] memory who = ISafe(owner).getOwners();
        for (uint256 i; i < who.length; ++i) {
            require(who[i] != relayer && who[i] != resolver && who[i] != guardian, "a server key can't be a Safe signer");
        }
        // A module can act for a Safe without its signers, so there must be none.
        (address[] memory modules,) = ISafe(owner).getModulesPaginated(address(1), 1);
        require(modules.length == 0, "the Safe has a module that can skip its signers");
        require(treasury != relayer && treasury != resolver && treasury != guardian, "the treasury can't be a server key");
    }
}
