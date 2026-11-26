// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ChainDeployment} from "./ChainDeployment.s.sol";

/// @notice Deploys/reuses Arbitrum Sepolia's TUSD and BurnMint pool with mint/burn roles.
contract DeployDestination is ChainDeployment {
    function run() external {
        _requireChain(ARBITRUM_SEPOLIA_CHAIN_ID);
        _preflight();
        Deployment memory d = _load(false);
        _startBroadcast();
        (, address broadcaster,) = vm.readCallers();
        d = _infrastructure(d, broadcaster);
        vm.stopBroadcast();
        _save(d);
    }
}
