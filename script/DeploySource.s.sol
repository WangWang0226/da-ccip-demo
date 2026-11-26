// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ChainDeployment} from "./ChainDeployment.s.sol";

/// @notice Deploys/reuses Ethereum Sepolia's TUSD, LockBox and LockRelease pool.
contract DeploySource is ChainDeployment {
    function run() external {
        _requireChain(ETHEREUM_SEPOLIA_CHAIN_ID);
        _preflight();
        Deployment memory d = _load(true);
        _startBroadcast();
        (, address broadcaster,) = vm.readCallers();
        d = _infrastructure(d, broadcaster);
        vm.stopBroadcast();
        _save(d);
    }
}
