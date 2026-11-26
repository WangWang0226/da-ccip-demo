// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {SourceTUSD} from "../src/token/SourceTUSD.sol";
import {DestinationTUSD} from "../src/token/DestinationTUSD.sol";

contract TUSDTest is Test {
    address internal admin = makeAddr("admin");
    address internal holder = makeAddr("holder");
    address internal pool = makeAddr("pool");

    function testSourceTokenHasFixedInitialSupply() public {
        SourceTUSD token = new SourceTUSD(holder, admin);

        assertEq(token.name(), "Toronto USD");
        assertEq(token.symbol(), "TUSD");
        assertEq(token.decimals(), 18);
        assertEq(token.totalSupply(), 1_000_000 ether);
        assertEq(token.balanceOf(holder), 1_000_000 ether);
        assertEq(token.getCCIPAdmin(), admin);
    }

    function testDestinationPoolRoleCanMintAndBurn() public {
        DestinationTUSD token = new DestinationTUSD(admin);

        vm.prank(admin);
        token.grantMintAndBurnRoles(pool);

        vm.startPrank(pool);
        token.mint(pool, 100 ether);
        token.burn(40 ether);
        vm.stopPrank();

        assertEq(token.balanceOf(pool), 60 ether);
        assertEq(token.totalSupply(), 60 ether);
    }

    function testDestinationRejectsUnauthorizedMint() public {
        DestinationTUSD token = new DestinationTUSD(admin);

        vm.expectRevert();
        token.mint(holder, 1 ether);
    }
}
