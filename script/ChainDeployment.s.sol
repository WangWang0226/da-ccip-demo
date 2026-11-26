// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts@5.3.0/token/ERC20/IERC20.sol";
import {AuthorizedCallers} from "@chainlink/contracts/src/v0.8/shared/access/AuthorizedCallers.sol";
import {ERC20LockBox} from "@chainlink/contracts-ccip/contracts/pools/ERC20LockBox.sol";
import {LockReleaseTokenPool} from "@chainlink/contracts-ccip/contracts/pools/LockReleaseTokenPool.sol";
import {BurnMintTokenPool} from "@chainlink/contracts-ccip/contracts/pools/BurnMintTokenPool.sol";
import {IBurnMintERC20} from "@chainlink/contracts-ccip/contracts/interfaces/IBurnMintERC20.sol";
import {TokenPool} from "@chainlink/contracts-ccip/contracts/pools/TokenPool.sol";
import {SourceTUSD} from "../src/token/SourceTUSD.sol";
import {DestinationTUSD} from "../src/token/DestinationTUSD.sol";
import {LoBVault} from "../src/LoBVault.sol";
import {SharedCCIPSender} from "../src/SharedCCIPSender.sol";
import {SharedCCIPReceiver} from "../src/SharedCCIPReceiver.sol";
import {BaseDeployment} from "./BaseDeployment.s.sol";

abstract contract ChainDeployment is BaseDeployment {
    function _infrastructure(Deployment memory d, address broadcaster) internal returns (Deployment memory) {
        bool source = _isSource();
        CcipConfig memory c = _localConfig();
        if (d.token == address(0)) {
            d.token = source
                ? address(new SourceTUSD(vm.envOr("INITIAL_TOKEN_HOLDER", broadcaster), broadcaster))
                : address(new DestinationTUSD(broadcaster));
        }
        _checkCode(d.token);
        _checkType(d.token, source ? "BaseERC20 2.0.0" : "CrossChainToken 2.0.0");
        if (source) {
            if (d.lockBox == address(0)) d.lockBox = address(new ERC20LockBox(d.token));
            _checkCode(d.lockBox);
            require(address(ERC20LockBox(d.lockBox).getToken()) == d.token, "lockbox token mismatch");
        }
        if (d.tokenPool == address(0)) {
            d.tokenPool = source
                ? address(new LockReleaseTokenPool(IERC20(d.token), 18, address(0), c.rmnProxy, c.router, d.lockBox))
                : address(new BurnMintTokenPool(IBurnMintERC20(d.token), 18, address(0), c.rmnProxy, c.router));
        }
        _checkCode(d.tokenPool);
        _checkType(d.tokenPool, source ? "LockReleaseTokenPool 2.0.0" : "BurnMintTokenPool 2.0.0");
        require(address(TokenPool(d.tokenPool).getToken()) == d.token, "pool token mismatch");
        if (source) {
            address[] memory existing = ERC20LockBox(d.lockBox).getAllAuthorizedCallers();
            bool found;
            for (uint256 i; i < existing.length; ++i) {
                if (existing[i] == d.tokenPool) found = true;
            }
            if (!found) {
                address[] memory additions = new address[](1);
                additions[0] = d.tokenPool;
                ERC20LockBox(d.lockBox)
                    .applyAuthorizedCallerUpdates(
                        AuthorizedCallers.AuthorizedCallerArgs({
                            addedCallers: additions, removedCallers: new address[](0)
                        })
                    );
            }
        } else {
            DestinationTUSD t = DestinationTUSD(d.token);
            if (!t.hasRole(t.MINTER_ROLE(), d.tokenPool) || !t.hasRole(t.BURNER_ROLE(), d.tokenPool)) {
                t.grantMintAndBurnRoles(d.tokenPool);
            }
        }
        return d;
    }

    function _application(Deployment memory d, address broadcaster) internal returns (Deployment memory) {
        bool source = _isSource();
        CcipConfig memory c = _localConfig();
        uint64 remoteSelector = _remoteConfig().chainSelector;
        if (d.endpoint == address(0)) {
            d.endpoint = source
                ? address(new SharedCCIPSender(d.token, c.router, remoteSelector, broadcaster))
                : address(new SharedCCIPReceiver(d.token, c.router, remoteSelector, broadcaster));
        }
        _checkCode(d.endpoint);
        for (uint8 id = 1; id <= 3; ++id) {
            address wallet = _lobAdmin(id);
            address vault = _vault(d, id);
            if (vault == address(0)) vault = address(new LoBVault(d.token, id, source, broadcaster, wallet));
            _checkCode(vault);
            LoBVault v = LoBVault(vault);
            require(v.hasRole(v.LOB_ADMIN_ROLE(), wallet), "LoB wallet differs from recorded vault");
            require(v.hasRole(v.DEFAULT_ADMIN_ROLE(), broadcaster), "wrong DA admin");
            if (v.operator() != d.endpoint) v.setOperator(d.endpoint);
            if (source) {
                SharedCCIPSender s = SharedCCIPSender(d.endpoint);
                require(
                    address(s.token()) == d.token && address(s.router()) == c.router
                        && s.destinationChainSelector() == remoteSelector,
                    "wrong sender"
                );
                if (s.sourceVaults(id) != vault || s.lobAdmins(id) != wallet) s.configureLoB(id, vault, wallet);
            } else {
                SharedCCIPReceiver r = SharedCCIPReceiver(d.endpoint);
                require(
                    address(r.token()) == d.token && r.getRouter() == c.router
                        && r.sourceChainSelector() == remoteSelector,
                    "wrong receiver"
                );
                if (r.destinationVaults(id) != vault) r.configureLoB(id, vault);
            }
            if (id == 1) d.vault1 = vault;
            else if (id == 2) d.vault2 = vault;
            else d.vault3 = vault;
        }
        return d;
    }
}
