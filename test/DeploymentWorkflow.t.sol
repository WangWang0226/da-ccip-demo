// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {BaseDeployment} from "../script/BaseDeployment.s.sol";
import {DeployChain} from "../script/DeployChain.s.sol";
import {RegisterToken} from "../script/RegisterToken.s.sol";
import {ConfigureLane} from "../script/ConfigureLane.s.sol";
import {ConfigureApplication} from "../script/ConfigureApplication.s.sol";
import {FundVaults} from "../script/FundVaults.s.sol";
import {VerifyDeployment} from "../script/VerifyDeployment.s.sol";
import {TokenAdminRegistry} from "@chainlink/contracts-ccip/contracts/tokenAdminRegistry/TokenAdminRegistry.sol";
import {
    RegistryModuleOwnerCustom
} from "@chainlink/contracts-ccip/contracts/tokenAdminRegistry/RegistryModuleOwnerCustom.sol";
import {TokenPool} from "@chainlink/contracts-ccip/contracts/pools/TokenPool.sol";
import {LoBVault} from "../src/LoBVault.sol";
import {SharedCCIPSender} from "../src/SharedCCIPSender.sol";
import {SharedCCIPReceiver} from "../src/SharedCCIPReceiver.sol";
import {RouterMock} from "./MultiLoB.t.sol";

/// @dev Drives the actual script bodies with in-memory deployment records, leaving zero filesystem residue.
contract WorkflowHarness is
    DeployChain,
    RegisterToken,
    ConfigureLane,
    ConfigureApplication,
    FundVaults,
    VerifyDeployment
{
    mapping(bool => Deployment) internal records;
    mapping(bool => CcipConfig) internal configs;

    function _startBroadcast() internal override {
        vm.startBroadcast(0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf);
    }

    function run()
        public
        view
        override(DeployChain, RegisterToken, ConfigureLane, ConfigureApplication, FundVaults, VerifyDeployment)
    {}

    function deploy() external {
        DeployChain.run();
    }

    function registerToken() external {
        RegisterToken.run();
    }

    function lane() external {
        ConfigureLane.run();
    }

    function application() external {
        ConfigureApplication.run();
    }

    function fund() external {
        FundVaults.run();
    }

    function verify() external view {
        VerifyDeployment.run();
    }

    function record(bool source) external view returns (Deployment memory) {
        return records[source];
    }

    function setRecord(bool source, Deployment memory d) external {
        records[source] = d;
    }

    function setConfig(bool source, CcipConfig memory c) external {
        configs[source] = c;
    }

    function _config(string memory key) internal view override returns (CcipConfig memory) {
        return configs[keccak256(bytes(key)) == keccak256("ethereumSepolia")];
    }

    function _load(bool source) internal view override returns (Deployment memory) {
        return records[source];
    }

    function _save(Deployment memory d) internal override {
        records[_isSource()] = d;
    }
}

contract ConfigHarness is BaseDeployment {
    function config(string memory key) external view returns (CcipConfig memory) {
        return _config(key);
    }

    function simulateSave() external {
        _save(Deployment(address(1), address(2), address(3), address(4), address(5), address(6), address(7)));
    }
}

contract DeploymentWorkflowTest is Test {
    address internal constant BROADCASTER = 0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf;
    uint256 internal constant SOURCE = 11155111;
    uint256 internal constant DESTINATION = 421614;
    WorkflowHarness internal workflow;
    TokenAdminRegistry internal sourceRegistry;
    TokenAdminRegistry internal destRegistry;

    function setUp() public {
        workflow = new WorkflowHarness();
        vm.deal(BROADCASTER, 100 ether);
        vm.setEnv("DA_DEPLOYER", vm.toString(BROADCASTER));
        vm.setEnv("LOB1_ADMIN", vm.toString(makeAddr("LoB1")));
        vm.setEnv("LOB2_ADMIN", vm.toString(makeAddr("LoB2")));
        vm.setEnv("LOB3_ADMIN", vm.toString(makeAddr("LoB3")));
        vm.setEnv("INITIAL_VAULT_FUNDING", "1000000000000000000000");
        vm.setEnv("INITIAL_TOKEN_HOLDER", vm.toString(BROADCASTER));
        sourceRegistry = _chainConfig(true);
        destRegistry = _chainConfig(false);
    }

    function _chainConfig(bool source) internal returns (TokenAdminRegistry registry) {
        registry = new TokenAdminRegistry();
        RegistryModuleOwnerCustom module = new RegistryModuleOwnerCustom(address(registry));
        registry.addRegistryModule(address(module));
        RouterMock router = new RouterMock();
        workflow.setConfig(
            source,
            BaseDeployment.CcipConfig({
                chainId: source ? SOURCE : DESTINATION,
                chainSelector: source ? uint64(16015286601757825753) : uint64(3478487238524512106),
                router: address(router),
                rmnProxy: address(router),
                tokenAdminRegistry: address(registry),
                registryModuleOwnerCustom: address(module)
            })
        );
    }

    function _deployBoth() internal {
        vm.chainId(SOURCE);
        workflow.deploy();
        vm.chainId(DESTINATION);
        workflow.deploy();
    }

    function _configureBoth() internal {
        for (uint256 i; i < 2; ++i) {
            vm.chainId(i == 0 ? SOURCE : DESTINATION);
            workflow.registerToken();
            workflow.lane();
            workflow.application();
        }
        vm.chainId(SOURCE);
        workflow.fund();
    }

    function testDeploymentRegistrationLanesRolesFundingAndVerification() public {
        _deployBoth();
        _configureBoth();
        workflow.verify();
        vm.chainId(DESTINATION);
        workflow.verify();
    }

    function testRerunsReuseAddressesAndDoNotRepeatFunding() public {
        _deployBoth();
        _configureBoth();
        BaseDeployment.Deployment memory beforeRecord = workflow.record(true);
        vm.chainId(SOURCE);
        workflow.deploy();
        workflow.registerToken();
        workflow.lane();
        workflow.application();
        workflow.fund();
        assertEq(keccak256(abi.encode(beforeRecord)), keccak256(abi.encode(workflow.record(true))));
        assertEq(LoBVault(beforeRecord.vault1).totalFunded(), 1_000 ether);
        // Spending source liquidity must not make the initial funding script mint or top it up again.
        vm.prank(beforeRecord.endpoint);
        LoBVault(beforeRecord.vault1).releaseToSender(100 ether);
        workflow.fund();
        assertEq(LoBVault(beforeRecord.vault1).token().balanceOf(beforeRecord.vault1), 900 ether);
        vm.chainId(DESTINATION);
        BaseDeployment.Deployment memory dest = workflow.record(false);
        workflow.deploy();
        workflow.registerToken();
        workflow.lane();
        workflow.application();
        assertEq(keccak256(abi.encode(dest)), keccak256(abi.encode(workflow.record(false))));
    }

    function testRegistrationResumesAfterClaim() public {
        vm.chainId(SOURCE);
        workflow.deploy();
        BaseDeployment.Deployment memory d = workflow.record(true);
        sourceRegistry.proposeAdministrator(d.token, BROADCASTER);
        workflow.registerToken();
        assertEq(sourceRegistry.getTokenConfig(d.token).administrator, BROADCASTER);
        assertEq(sourceRegistry.getPool(d.token), d.tokenPool);
    }

    function testRejectsPhantomDeploymentInsteadOfRedeploying() public {
        vm.chainId(SOURCE);
        BaseDeployment.Deployment memory d;
        d.token = makeAddr("not deployed");
        workflow.setRecord(true, d);
        vm.expectRevert("missing contract code; check RPC and deployment record");
        workflow.deploy();
    }

    function testLaneAndApplicationRequireRemoteDeployment() public {
        vm.chainId(SOURCE);
        workflow.deploy();
        vm.expectRevert("deploy remote chain first");
        workflow.lane();
        vm.expectRevert("deploy remote application first");
        workflow.application();
    }

    function testVerifierDetectsRouteDrift() public {
        _deployBoth();
        _configureBoth();
        BaseDeployment.Deployment memory d = workflow.record(true);
        vm.prank(BROADCASTER);
        SharedCCIPSender(d.endpoint).setDestinationReceiver(makeAddr("wrong receiver"));
        vm.expectRevert("sender route mismatch");
        workflow.verify();
    }

    function testVerifierDetectsLoBRoleDrift() public {
        _deployBoth();
        _configureBoth();
        BaseDeployment.Deployment memory d = workflow.record(false);
        vm.chainId(DESTINATION);
        LoBVault vault = LoBVault(d.vault1);
        bytes32 role = vault.LOB_ADMIN_ROLE();
        vm.prank(BROADCASTER);
        vault.revokeRole(role, makeAddr("LoB1"));
        vm.expectRevert("vault roles mismatch");
        workflow.verify();
    }

    function testConfigPreservesSelectorPrecisionAndDryRunDoesNotWrite() public {
        ConfigHarness h = new ConfigHarness();
        assertEq(h.config("ethereumSepolia").chainSelector, 16015286601757825753);
        assertEq(h.config("arbitrumSepolia").chainSelector, 3478487238524512106);
        vm.chainId(SOURCE);
        string memory path = string.concat(vm.projectRoot(), "/deployments/ethereum-sepolia.json");
        bool existed = vm.exists(path);
        bytes32 beforeHash = existed ? keccak256(bytes(vm.readFile(path))) : bytes32(0);
        h.simulateSave();
        assertEq(vm.exists(path), existed);
        if (existed) assertEq(keccak256(bytes(vm.readFile(path))), beforeHash);
    }
}
