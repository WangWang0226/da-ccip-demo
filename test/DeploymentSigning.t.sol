// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {BaseDeployment} from "../script/BaseDeployment.s.sol";

contract SigningHarness is BaseDeployment {
    function signer() external returns (address sender) {
        _startBroadcast();
        (, sender,) = vm.readCallers();
        vm.stopBroadcast();
    }
}

contract DeploymentSigningTest is Test {
    SigningHarness internal harness;

    function setUp() public {
        harness = new SigningHarness();
        vm.setEnv("DA_DEPLOYER", vm.toString(vm.addr(1)));
    }

    // Foundry env writes are process-wide; keep key variants in one sequential test.
    function testSigningUsesBothPrefixesAndRejectsMismatchedDeployer() public {
        string memory key = "0000000000000000000000000000000000000000000000000000000000000001";
        vm.setEnv("DA_DEPLOYER", vm.toString(vm.addr(1)));
        vm.setEnv("DA_DEPLOYER_PRIVATE_KEY", key);
        assertEq(harness.signer(), vm.addr(1));
        vm.setEnv("DA_DEPLOYER_PRIVATE_KEY", string.concat("0x", key));
        assertEq(harness.signer(), vm.addr(1));
        vm.setEnv("DA_DEPLOYER_PRIVATE_KEY", "0x02");
        vm.expectRevert("deployer signer mismatch");
        harness.signer();
    }
}
