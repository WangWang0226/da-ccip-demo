// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts@5.3.0/token/ERC20/IERC20.sol";
import {AuthorizedCallers} from "@chainlink/contracts/src/v0.8/shared/access/AuthorizedCallers.sol";
import {ERC20LockBox} from "@chainlink/contracts-ccip/contracts/pools/ERC20LockBox.sol";
import {LockReleaseTokenPool} from "@chainlink/contracts-ccip/contracts/pools/LockReleaseTokenPool.sol";
import {BurnMintTokenPool} from "@chainlink/contracts-ccip/contracts/pools/BurnMintTokenPool.sol";
import {IBurnMintERC20} from "@chainlink/contracts-ccip/contracts/interfaces/IBurnMintERC20.sol";
import {SourceTUSD} from "../src/token/SourceTUSD.sol";
import {DestinationTUSD} from "../src/token/DestinationTUSD.sol";

contract TokenPoolsTest is Test {
    address internal admin = makeAddr("admin");
    address internal router = makeAddr("router");
    address internal rmnProxy = makeAddr("rmnProxy");

    function testSourcePoolUsesAndIsAuthorizedOnLockBox() public {
        SourceTUSD token = new SourceTUSD(admin, admin);
        ERC20LockBox lockBox = new ERC20LockBox(address(token));
        LockReleaseTokenPool pool =
            new LockReleaseTokenPool(IERC20(address(token)), 18, address(0), rmnProxy, router, address(lockBox));
        address[] memory additions = new address[](1);
        additions[0] = address(pool);
        lockBox.applyAuthorizedCallerUpdates(
            AuthorizedCallers.AuthorizedCallerArgs({addedCallers: additions, removedCallers: new address[](0)})
        );

        assertEq(pool.getLockBox(), address(lockBox));
        assertEq(lockBox.getAllAuthorizedCallers()[0], address(pool));
        assertTrue(lockBox.isTokenSupported(address(token)));
    }

    function testDestinationPoolReceivesMintAndBurnRoles() public {
        DestinationTUSD token = new DestinationTUSD(address(this));
        BurnMintTokenPool pool = new BurnMintTokenPool(IBurnMintERC20(address(token)), 18, address(0), rmnProxy, router);
        token.grantMintAndBurnRoles(address(pool));

        assertTrue(token.hasRole(token.MINTER_ROLE(), address(pool)));
        assertTrue(token.hasRole(token.BURNER_ROLE(), address(pool)));
        assertEq(address(pool.getToken()), address(token));
    }
}
