// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {ITypeAndVersion} from "@chainlink/contracts/src/v0.8/shared/interfaces/ITypeAndVersion.sol";

abstract contract BaseDeployment is Script {
    function _startBroadcast() internal virtual {
        string memory key = vm.envString("DA_DEPLOYER_PRIVATE_KEY");
        if (bytes(key).length == 64) key = string.concat("0x", key);
        uint256 privateKey = vm.parseUint(key);
        require(vm.addr(privateKey) == vm.envAddress("DA_DEPLOYER"), "deployer signer mismatch");
        vm.startBroadcast(privateKey);
    }

    uint256 internal constant ETHEREUM_SEPOLIA_CHAIN_ID = 11_155_111;
    uint256 internal constant ARBITRUM_SEPOLIA_CHAIN_ID = 421_614;

    struct CcipConfig {
        uint256 chainId;
        uint64 chainSelector;
        address router;
        address rmnProxy;
        address tokenAdminRegistry;
        address registryModuleOwnerCustom;
    }

    struct Deployment {
        address token;
        address tokenPool;
        address lockBox;
        address endpoint;
        address vault1;
        address vault2;
        address vault3;
    }

    function _isSource() internal view returns (bool) {
        require(
            block.chainid == ETHEREUM_SEPOLIA_CHAIN_ID || block.chainid == ARBITRUM_SEPOLIA_CHAIN_ID,
            "unsupported chain"
        );
        return block.chainid == ETHEREUM_SEPOLIA_CHAIN_ID;
    }

    function _localConfig() internal view returns (CcipConfig memory) {
        return _config(_isSource() ? "ethereumSepolia" : "arbitrumSepolia");
    }

    function _remoteConfig() internal view returns (CcipConfig memory) {
        return _config(_isSource() ? "arbitrumSepolia" : "ethereumSepolia");
    }

    function _network(bool source) internal pure returns (string memory) {
        return source ? "ethereum-sepolia" : "arbitrum-sepolia";
    }

    function _path(bool source) internal view returns (string memory) {
        return string.concat(vm.projectRoot(), "/deployments/", _network(source), ".json");
    }

    function _addressOrZero(string memory json, string memory key) internal view returns (address) {
        return vm.keyExistsJson(json, key) ? vm.parseJsonAddress(json, key) : address(0);
    }

    function _load(bool source) internal view virtual returns (Deployment memory d) {
        string memory path = _path(source);
        if (!vm.exists(path)) return d;
        string memory json = vm.readFile(path);
        require(
            vm.parseJsonUint(json, ".chainId") == (source ? ETHEREUM_SEPOLIA_CHAIN_ID : ARBITRUM_SEPOLIA_CHAIN_ID),
            "store chain mismatch"
        );
        d = Deployment({
            token: _addressOrZero(json, ".token"),
            tokenPool: _addressOrZero(json, ".tokenPool"),
            lockBox: _addressOrZero(json, ".lockBox"),
            endpoint: _addressOrZero(json, ".endpoint"),
            vault1: _addressOrZero(json, ".vault1"),
            vault2: _addressOrZero(json, ".vault2"),
            vault3: _addressOrZero(json, ".vault3")
        });
    }

    function _vault(Deployment memory d, uint8 id) internal pure returns (address) {
        return id == 1 ? d.vault1 : id == 2 ? d.vault2 : d.vault3;
    }

    function _lobAdmin(uint8 id) internal view returns (address wallet) {
        wallet = vm.envAddress(string.concat("LOB", vm.toString(id), "_ADMIN"));
        require(wallet != address(0), "zero LoB wallet");
    }

    function _checkCode(address target) internal view {
        require(target.code.length > 0, "missing contract code; check RPC and deployment record");
    }

    function _checkType(address target, string memory expected) internal pure {
        require(
            keccak256(bytes(ITypeAndVersion(target).typeAndVersion())) == keccak256(bytes(expected)),
            "unexpected contract type/version"
        );
    }

    function _preflight() internal view {
        CcipConfig memory c = _localConfig();
        require(c.chainId == block.chainid, "config chain mismatch");
        _checkCode(c.router);
        _checkCode(c.rmnProxy);
        _checkCode(c.tokenAdminRegistry);
        _checkCode(c.registryModuleOwnerCustom);
        _checkType(c.tokenAdminRegistry, "TokenAdminRegistry 1.5.0");
        _checkType(c.registryModuleOwnerCustom, "RegistryModuleOwnerCustom 1.6.0");
    }

    function _save(Deployment memory d) internal virtual {
        if (!vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) && !vm.isContext(VmSafe.ForgeContext.ScriptResume)) {
            console.log("NOT SENT (simulation only; deployment store unchanged)");
            return;
        }
        string memory key = "deployment";
        vm.serializeUint(key, "chainId", block.chainid);
        vm.serializeAddress(key, "token", d.token);
        vm.serializeAddress(key, "tokenPool", d.tokenPool);
        vm.serializeAddress(key, "lockBox", d.lockBox);
        vm.serializeAddress(key, "endpoint", d.endpoint);
        vm.serializeAddress(key, "vault1", d.vault1);
        vm.serializeAddress(key, "vault2", d.vault2);
        vm.serializeAddress(key, "vault3", d.vault3);
        string memory json = vm.serializeString(key, "status", "candidate-unconfirmed");
        vm.writeJson(json, _path(_isSource()));
        console.log("SENDING (unconfirmed); run VerifyDeployment after receipts land");
    }

    function _outcome() internal view {
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume)) {
            console.log("SENDING (unconfirmed); read state back to confirm");
        } else {
            console.log("NOT SENT (simulation only)");
        }
    }

    function _config(string memory key) internal view virtual returns (CcipConfig memory result) {
        string memory json = vm.readFile(string.concat(vm.projectRoot(), "/config/chains.json"));
        string memory root = string.concat(".", key);
        result = CcipConfig({
            chainId: vm.parseJsonUint(json, string.concat(root, ".chainId")),
            chainSelector: uint64(vm.parseUint(vm.parseJsonString(json, string.concat(root, ".chainSelector")))),
            router: vm.parseJsonAddress(json, string.concat(root, ".router")),
            rmnProxy: vm.parseJsonAddress(json, string.concat(root, ".rmnProxy")),
            tokenAdminRegistry: vm.parseJsonAddress(json, string.concat(root, ".tokenAdminRegistry")),
            registryModuleOwnerCustom: vm.parseJsonAddress(json, string.concat(root, ".registryModuleOwnerCustom"))
        });
    }

    function _requireChain(uint256 expected) internal view {
        require(block.chainid == expected, "wrong deployment chain");
    }
}
