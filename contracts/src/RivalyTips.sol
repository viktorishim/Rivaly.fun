// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import {ISignatureTransfer} from "./interfaces/ISignatureTransfer.sol";
import {IBatchSignatureTransfer} from "./interfaces/IBatchSignatureTransfer.sol";
import {UsdcPermit} from "./interfaces/IUsdcPermit.sol";

/// @title Rivaly tips
/// @notice One person sends USDC to another, and Rivaly's fee is paid beside it.
/// Both payments go straight from the sender's wallet under one signature: either
/// both happen or neither does. This contract never holds money, has no owner and
/// no settings. The sender signs their own wallet, the person, the tip and the fee, and
/// the fee can never be more than 5% of the tip.
contract RivalyTips {
    bytes32 public constant TIP_TYPEHASH = keccak256("Tip(address from,address to,uint256 amount,uint256 fee)");
    string public constant TIP_WITNESS_TYPE =
        "Tip witness)Tip(address from,address to,uint256 amount,uint256 fee)TokenPermissions(address token,uint256 amount)";
    /// @notice The highest fee this contract accepts, in basis points of the tip.
    uint256 public constant MAX_FEE_BPS = 500;

    IERC20 public immutable USDC;
    IBatchSignatureTransfer public immutable PERMIT2;
    /// @notice The escrow: money sent straight to it would be stray, so it can't be tipped.
    address public immutable ROOMS;
    /// @notice Where the fee goes. Fixed when the contract is deployed.
    address public immutable TREASURY;

    /// @notice `from` and `nonce` together name one signed tip, whoever submitted it.
    event Tipped(address indexed from, address indexed to, uint256 amount, uint256 fee, uint256 indexed nonce);

    error BadAddress();
    error BadAmount();
    error FeeTooHigh();

    // `rooms` must have code, which also rules out the zero address.
    // forge-lint: disable-next-line(missing-zero-check)
    constructor(IERC20 usdc, IBatchSignatureTransfer permit2, address rooms, address treasury) {
        if (address(usdc).code.length == 0 || address(permit2).code.length == 0 || rooms.code.length == 0) revert BadAddress();
        // Fees sent to any of these would be stray or stuck.
        if (treasury == address(0) || treasury == rooms || treasury == address(usdc) || treasury == address(permit2)) revert BadAddress();
        USDC = usdc;
        PERMIT2 = permit2;
        ROOMS = rooms;
        TREASURY = treasury;
    }

    struct Tip {
        address from;
        address to;
        uint256 amount;
        uint256 fee;
        uint256 nonce;
        uint256 deadline;
    }

    /// @notice Pays `t.amount` to `t.to` and `t.fee` to the treasury. Anyone may submit it.
    function tip(Tip calldata t, bytes calldata signature) external {
        _check(t);
        _pay(t, signature);
    }

    /// @notice As `tip`, with the sender's one-time USDC permit for Permit2 submitted first.
    function tipWithUsdcPermit(Tip calldata t, bytes calldata signature, UsdcPermit calldata usdcPermit) external {
        _check(t);
        // Already used, by us or someone else, is fine: the payment below decides.
        try IERC20Permit(address(USDC)).permit(
            t.from, address(PERMIT2), usdcPermit.value, usdcPermit.deadline, usdcPermit.v, usdcPermit.r, usdcPermit.s
        ) {} catch {}
        _pay(t, signature);
    }

    /// Every check, and the event, before any outside call. `_pay` reverts all of it if it fails.
    function _check(Tip calldata t) internal {
        if (t.amount == 0) revert BadAmount();
        // Divides rather than multiplies, so no amount can overflow its way past the cap.
        if (t.fee > t.amount / 10_000 * MAX_FEE_BPS + (t.amount % 10_000) * MAX_FEE_BPS / 10_000) revert FeeTooHigh();
        // Money sent to any of these contracts would be stuck there for good.
        if (
            t.to == address(0) || t.to == t.from || t.to == address(this) || t.to == ROOMS || t.to == address(USDC)
                || t.to == address(PERMIT2)
        ) revert BadAddress();
        emit Tipped(t.from, t.to, t.amount, t.fee, t.nonce);
    }

    function _pay(Tip calldata t, bytes calldata signature) internal {
        ISignatureTransfer.TokenPermissions[] memory permitted = new ISignatureTransfer.TokenPermissions[](2);
        permitted[0] = ISignatureTransfer.TokenPermissions({token: address(USDC), amount: t.amount});
        permitted[1] = ISignatureTransfer.TokenPermissions({token: address(USDC), amount: t.fee});
        ISignatureTransfer.SignatureTransferDetails[] memory pay = new ISignatureTransfer.SignatureTransferDetails[](2);
        pay[0] = ISignatureTransfer.SignatureTransferDetails({to: t.to, requestedAmount: t.amount});
        pay[1] = ISignatureTransfer.SignatureTransferDetails({to: TREASURY, requestedAmount: t.fee});
        PERMIT2.permitWitnessTransferFrom(
            IBatchSignatureTransfer.PermitBatchTransferFrom({permitted: permitted, nonce: t.nonce, deadline: t.deadline}),
            pay,
            t.from,
            keccak256(abi.encode(TIP_TYPEHASH, t.from, t.to, t.amount, t.fee)),
            TIP_WITNESS_TYPE,
            signature
        );
    }
}
