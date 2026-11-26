// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {BaseERC20} from "@chainlink/contracts-ccip/contracts/tokens/BaseERC20.sol";

/// @notice Canonical Toronto USD locked on Ethereum Sepolia.
contract SourceTUSD is BaseERC20 {
    uint256 public constant INITIAL_SUPPLY = 1_000_000 ether;

    constructor(address initialHolder, address ccipAdmin)
        BaseERC20(ConstructorParams({
                name: "Toronto USD",
                symbol: "TUSD",
                maxSupply: 0,
                preMint: INITIAL_SUPPLY,
                preMintRecipient: initialHolder,
                decimals: 18,
                ccipAdmin: ccipAdmin
            }))
    {}
}
