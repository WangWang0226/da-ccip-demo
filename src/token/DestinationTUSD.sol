// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {BaseERC20} from "@chainlink/contracts-ccip/contracts/tokens/BaseERC20.sol";
import {CrossChainToken} from "@chainlink/contracts-ccip/contracts/tokens/CrossChainToken.sol";

/// @notice Toronto USD representation minted on Arbitrum Sepolia by its CCIP pool.
contract DestinationTUSD is CrossChainToken {
    constructor(address admin)
        CrossChainToken(
            BaseERC20.ConstructorParams({
                name: "Toronto USD",
                symbol: "TUSD",
                maxSupply: 0,
                preMint: 0,
                preMintRecipient: address(0),
                decimals: 18,
                ccipAdmin: admin
            }),
            admin,
            admin
        )
    {}
}
