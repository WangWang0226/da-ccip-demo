// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {TokenPool} from "@chainlink/contracts-ccip/contracts/pools/TokenPool.sol";
import {RateLimiter} from "@chainlink/contracts-ccip/contracts/libraries/RateLimiter.sol";
import {BaseDeployment} from "./BaseDeployment.s.sol";

/// @notice Configures the local pool using the opposite chain's deployment record and selector.
contract ConfigureLane is BaseDeployment {
    function run() public virtual {
        _preflight();
        Deployment memory local = _load(_isSource());
        Deployment memory remote = _load(!_isSource());
        _checkCode(local.tokenPool);
        require(remote.tokenPool != address(0) && remote.token != address(0), "deploy remote chain first");
        uint64 selector = _remoteConfig().chainSelector;
        TokenPool pool = TokenPool(local.tokenPool);
        if (pool.isSupportedChain(selector)) {
            require(
                keccak256(pool.getRemoteToken(selector)) == keccak256(abi.encode(remote.token)), "remote token differs"
            );
            bytes[] memory existing = pool.getRemotePools(selector);
            require(
                existing.length == 1 && keccak256(existing[0]) == keccak256(abi.encode(remote.tokenPool)),
                "remote pool differs"
            );
            return;
        }
        bytes[] memory pools = new bytes[](1);
        pools[0] = abi.encode(remote.tokenPool);
        TokenPool.ChainUpdate[] memory additions = new TokenPool.ChainUpdate[](1);
        additions[0] = TokenPool.ChainUpdate({
            remoteChainSelector: selector,
            remotePoolAddresses: pools,
            remoteTokenAddress: abi.encode(remote.token),
            outboundRateLimiterConfig: RateLimiter.Config({isEnabled: false, capacity: 0, rate: 0}),
            inboundRateLimiterConfig: RateLimiter.Config({isEnabled: false, capacity: 0, rate: 0})
        });
        _startBroadcast();
        pool.applyChainUpdates(new uint64[](0), additions);
        vm.stopBroadcast();
        require(pool.isSupportedChain(selector), "lane configuration failed");
        _outcome();
    }
}
