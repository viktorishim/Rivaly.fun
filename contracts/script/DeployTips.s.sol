// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {RivalyTips} from "../src/RivalyTips.sol";
import {RivalyRooms} from "../src/RivalyRooms.sol";
import {IBatchSignatureTransfer} from "../src/interfaces/IBatchSignatureTransfer.sol";

/// Deploys RivalyTips beside a RivalyRooms that is already live. The token and
/// the treasury are read from that contract, so tips can't point anywhere else.
///
/// Env: ROOMS   the live RivalyRooms address
contract DeployTips is Script {
    address internal constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;

    function run() external returns (RivalyTips tips) {
        require(block.chainid == 99_801 || block.chainid == 99_901, "not an Elysium chain");
        RivalyRooms rooms = RivalyRooms(vm.envAddress("ROOMS"));
        address treasury = rooms.treasury();
        address usdc = address(rooms.USDC());
        if (block.chainid == 99_901) require(treasury.code.length > 0, "the treasury must be the Safe");

        vm.startBroadcast();
        tips = new RivalyTips(IERC20(usdc), IBatchSignatureTransfer(PERMIT2), address(rooms), treasury);
        vm.stopBroadcast();

        console.log("RivalyTips", address(tips));
        console.log("USDC", usdc);
        console.log("treasury", treasury);
    }
}
