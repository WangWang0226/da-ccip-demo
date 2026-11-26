// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {console} from "forge-std/Script.sol";
import {TokenAdminRegistry} from "@chainlink/contracts-ccip/contracts/tokenAdminRegistry/TokenAdminRegistry.sol";
import {TokenPool} from "@chainlink/contracts-ccip/contracts/pools/TokenPool.sol";
import {ERC20LockBox} from "@chainlink/contracts-ccip/contracts/pools/ERC20LockBox.sol";
import {LockReleaseTokenPool} from "@chainlink/contracts-ccip/contracts/pools/LockReleaseTokenPool.sol";
import {BaseERC20} from "@chainlink/contracts-ccip/contracts/tokens/BaseERC20.sol";
import {DestinationTUSD} from "../src/token/DestinationTUSD.sol";
import {SharedCCIPSender} from "../src/SharedCCIPSender.sol";
import {SharedCCIPReceiver} from "../src/SharedCCIPReceiver.sol";
import {LoBVault} from "../src/LoBVault.sol";
import {BaseDeployment} from "./BaseDeployment.s.sol";

/// @notice Reads the mined token/pool/route/role/vault state; performs no transactions or file writes.
contract VerifyDeployment is BaseDeployment {
    function run() public view virtual {
        _preflight();
        bool source = _isSource();
        Deployment memory d = _load(source);
        Deployment memory remote = _load(!source);
        CcipConfig memory c = _localConfig();
        uint64 remoteSelector = _remoteConfig().chainSelector;
        address deployer = vm.envAddress("DA_DEPLOYER");
        _checkCode(d.token);
        _checkCode(d.tokenPool);
        _checkCode(d.endpoint);
        _checkType(d.token, source ? "BaseERC20 2.0.0" : "CrossChainToken 2.0.0");
        _checkType(d.tokenPool, source ? "LockReleaseTokenPool 2.0.0" : "BurnMintTokenPool 2.0.0");
        BaseERC20 t = BaseERC20(d.token);
        require(
            keccak256(bytes(t.name())) == keccak256("Toronto USD") && keccak256(bytes(t.symbol())) == keccak256("TUSD"),
            "token metadata mismatch"
        );
        require(t.decimals() == 18 && t.maxSupply() == 0 && t.getCCIPAdmin() == deployer, "token config mismatch");
        TokenAdminRegistry.TokenConfig memory registered =
            TokenAdminRegistry(c.tokenAdminRegistry).getTokenConfig(d.token);
        require(
            registered.administrator == deployer && registered.pendingAdministrator == address(0)
                && registered.tokenPool == d.tokenPool,
            "registry mismatch"
        );
        TokenPool pool = TokenPool(d.tokenPool);
        require(
            pool.owner() == deployer && address(pool.getToken()) == d.token && pool.getTokenDecimals() == 18
                && pool.getRmnProxy() == c.rmnProxy,
            "pool mismatch"
        );
        (address router,,) = pool.getDynamicConfig();
        require(router == c.router, "pool router mismatch");
        require(
            remote.token != address(0) && remote.tokenPool != address(0) && remote.endpoint != address(0),
            "remote deployment missing"
        );
        require(
            pool.isSupportedChain(remoteSelector)
                && keccak256(pool.getRemoteToken(remoteSelector)) == keccak256(abi.encode(remote.token)),
            "lane token mismatch"
        );
        bytes[] memory pools = pool.getRemotePools(remoteSelector);
        require(
            pools.length == 1 && keccak256(pools[0]) == keccak256(abi.encode(remote.tokenPool)), "lane pool mismatch"
        );
        if (source) {
            _checkCode(d.lockBox);
            require(t.totalSupply() == 1_000_000 ether, "canonical supply mismatch");
            ERC20LockBox box = ERC20LockBox(d.lockBox);
            address[] memory callers = box.getAllAuthorizedCallers();
            require(
                box.owner() == deployer && address(box.getToken()) == d.token && callers.length == 1
                    && callers[0] == d.tokenPool,
                "lockbox mismatch"
            );
            require(LockReleaseTokenPool(d.tokenPool).getLockBox() == d.lockBox, "pool lockbox mismatch");
            SharedCCIPSender sender = SharedCCIPSender(d.endpoint);
            require(
                sender.hasRole(sender.DEFAULT_ADMIN_ROLE(), deployer) && !sender.paused(),
                "sender deployer/pause mismatch"
            );
            require(
                address(sender.token()) == d.token && address(sender.router()) == c.router
                    && sender.destinationChainSelector() == remoteSelector
                    && sender.destinationReceiver() == remote.endpoint,
                "sender route mismatch"
            );
            require(sender.router().isChainSupported(remoteSelector), "router lane unavailable");
        } else {
            DestinationTUSD dest = DestinationTUSD(d.token);
            require(
                dest.hasRole(dest.DEFAULT_ADMIN_ROLE(), deployer)
                    && dest.hasRole(dest.BURN_MINT_ADMIN_ROLE(), deployer),
                "token deployer role mismatch"
            );
            require(
                dest.hasRole(dest.MINTER_ROLE(), d.tokenPool) && dest.hasRole(dest.BURNER_ROLE(), d.tokenPool),
                "pool mint/burn roles missing"
            );
            SharedCCIPReceiver receiver = SharedCCIPReceiver(d.endpoint);
            require(
                receiver.hasRole(receiver.DEFAULT_ADMIN_ROLE(), deployer) && !receiver.paused(),
                "receiver deployer/pause mismatch"
            );
            require(
                address(receiver.token()) == d.token && receiver.getRouter() == c.router
                    && receiver.sourceChainSelector() == remoteSelector && receiver.sourceSender() == remote.endpoint,
                "receiver route mismatch"
            );
        }
        for (uint8 id = 1; id <= 3; ++id) {
            address vaultAddress = _vault(d, id);
            _checkCode(vaultAddress);
            LoBVault v = LoBVault(vaultAddress);
            require(
                address(v.token()) == d.token && v.lobId() == id && v.isSource() == source && v.operator() == d.endpoint
                    && !v.paused(),
                "vault mismatch"
            );
            require(
                v.hasRole(v.DEFAULT_ADMIN_ROLE(), deployer) && v.hasRole(v.LOB_ADMIN_ROLE(), _lobAdmin(id)),
                "vault roles mismatch"
            );
            if (source) {
                SharedCCIPSender s = SharedCCIPSender(d.endpoint);
                require(s.sourceVaults(id) == vaultAddress && s.lobAdmins(id) == _lobAdmin(id), "source LoB mismatch");
                require(
                    v.totalFunded() >= vm.envOr("INITIAL_VAULT_FUNDING", uint256(1_000 ether)),
                    "vault funding incomplete"
                );
            } else {
                require(
                    SharedCCIPReceiver(d.endpoint).destinationVaults(id) == vaultAddress, "destination LoB mismatch"
                );
            }
            console.log("LoB vault", id, vaultAddress);
            console.log("TUSD balance (base units)", t.balanceOf(vaultAddress));
        }
        console.log("VERIFIED: mined deployment state on chain", block.chainid);
    }
}
