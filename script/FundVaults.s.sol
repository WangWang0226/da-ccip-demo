// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LoBVault} from "../src/LoBVault.sol";
import {BaseDeployment} from "./BaseDeployment.s.sol";

/// @notice Funds each source vault up to a cumulative funding target, without topping up spent balances on reruns.
contract FundVaults is BaseDeployment {
    function run() public virtual {
        _requireChain(ETHEREUM_SEPOLIA_CHAIN_ID);
        Deployment memory d = _load(true);
        _checkCode(d.token);
        uint256 target = vm.envOr("INITIAL_VAULT_FUNDING", uint256(1_000 ether));
        require(target > 0, "zero funding target");
        _startBroadcast();
        for (uint8 id = 1; id <= 3; ++id) {
            LoBVault vault = LoBVault(_vault(d, id));
            uint256 funded = vault.totalFunded();
            if (funded < target) {
                uint256 amount = target - funded;
                require(IERC20(d.token).approve(address(vault), amount), "approve failed");
                vault.fund(amount);
                require(IERC20(d.token).approve(address(vault), 0), "reset failed");
            }
        }
        vm.stopBroadcast();
        _outcome();
    }
}
