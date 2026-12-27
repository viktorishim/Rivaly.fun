// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ISignatureTransfer} from "./ISignatureTransfer.sol";

/// @notice Permit2's batch transfer: several payments under one signature, all or
/// none of them. Matches Permit2's ISignatureTransfer exactly.
interface IBatchSignatureTransfer {
    struct PermitBatchTransferFrom {
        ISignatureTransfer.TokenPermissions[] permitted;
        uint256 nonce;
        uint256 deadline;
    }

    function permitWitnessTransferFrom(
        PermitBatchTransferFrom memory permit,
        ISignatureTransfer.SignatureTransferDetails[] calldata transferDetails,
        address owner,
        bytes32 witness,
        string calldata witnessTypeString,
        bytes calldata signature
    ) external;
}
