// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {TokenAdminRegistry} from "@chainlink/contracts-ccip/contracts/tokenAdminRegistry/TokenAdminRegistry.sol";
import {
    RegistryModuleOwnerCustom
} from "@chainlink/contracts-ccip/contracts/tokenAdminRegistry/RegistryModuleOwnerCustom.sol";
import {TokenPool} from "@chainlink/contracts-ccip/contracts/pools/TokenPool.sol";
import {BaseDeployment} from "./BaseDeployment.s.sol";

/// @notice Resumes the claim/accept/set-pool sequence without repeating completed transactions.
contract RegisterToken is BaseDeployment {
    function run() public virtual {
        _preflight();
        Deployment memory d = _load(_isSource());
        _checkCode(d.token);
        _checkCode(d.tokenPool);
        require(address(TokenPool(d.tokenPool).getToken()) == d.token, "pool token mismatch");
        CcipConfig memory c = _localConfig();
        TokenAdminRegistry registry = TokenAdminRegistry(c.tokenAdminRegistry);
        TokenAdminRegistry.TokenConfig memory state = registry.getTokenConfig(d.token);
        _startBroadcast();
        (, address broadcaster,) = vm.readCallers();
        if (state.administrator == address(0)) {
            if (state.pendingAdministrator == address(0)) {
                RegistryModuleOwnerCustom(c.registryModuleOwnerCustom).registerAdminViaGetCCIPAdmin(d.token);
            } else {
                require(state.pendingAdministrator == broadcaster, "different pending admin");
            }
            registry.acceptAdminRole(d.token);
        } else {
            require(state.administrator == broadcaster, "different token administrator");
        }
        if (state.tokenPool != d.tokenPool) {
            require(state.tokenPool == address(0), "active pool differs; explicit migration required");
            registry.setPool(d.token, d.tokenPool);
        }
        vm.stopBroadcast();
        require(registry.getPool(d.token) == d.tokenPool, "pool activation failed");
        _outcome();
    }
}
