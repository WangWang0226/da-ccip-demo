// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ChainDeployment} from "./ChainDeployment.s.sol";

/// @notice Deploys/reuses token infrastructure, endpoint and three vaults on the selected chain.
contract DeployChain is ChainDeployment {
    function run() public virtual {
        _preflight();
        Deployment memory d = _load(_isSource());
        // Resolve input before broadcast; three distinct wallets keep the demo's identities separate.
        require(
            _lobAdmin(1) != _lobAdmin(2) && _lobAdmin(1) != _lobAdmin(3) && _lobAdmin(2) != _lobAdmin(3),
            "LoB wallets must differ"
        );
        _startBroadcast();
        (, address broadcaster,) = vm.readCallers();
        d = _infrastructure(d, broadcaster);
        d = _application(d, broadcaster);
        vm.stopBroadcast();
        _save(d);
    }
}
