// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {SafeERC20, IERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice One LoB's custody account; only its configured bridge endpoint can move settlement funds.
contract LoBVault is AccessControl, Pausable {
    using SafeERC20 for IERC20;

    IERC20 public immutable token;
    uint8 public immutable lobId;
    bool public immutable isSource;
    address public operator;
    uint256 public totalFunded;
    bytes32 public constant LOB_ADMIN_ROLE = keccak256("LOB_ADMIN_ROLE");

    event OperatorSet(address indexed operator);
    event Funded(address indexed from, uint256 amount);
    event SettlementCredited(uint256 amount);

    constructor(address token_, uint8 lobId_, bool source_, address daAdmin, address lobAdmin) {
        require(token_.code.length > 0 && daAdmin != address(0) && lobAdmin != address(0), "invalid address");
        require(lobId_ >= 1 && lobId_ <= 3, "invalid LoB");
        token = IERC20(token_);
        lobId = lobId_;
        isSource = source_;
        _grantRole(DEFAULT_ADMIN_ROLE, daAdmin);
        _grantRole(LOB_ADMIN_ROLE, lobAdmin);
    }

    function setOperator(address endpoint) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(endpoint != address(0) && endpoint.code.length > 0, "invalid operator");
        operator = endpoint;
        emit OperatorSet(endpoint);
    }

    function setPaused(bool value) external {
        require(hasRole(DEFAULT_ADMIN_ROLE, msg.sender) || hasRole(LOB_ADMIN_ROLE, msg.sender), "not admin");
        if (value) _pause();
        else _unpause();
    }

    function fund(uint256 amount) external whenNotPaused {
        require(hasRole(DEFAULT_ADMIN_ROLE, msg.sender) || hasRole(LOB_ADMIN_ROLE, msg.sender), "not admin");
        require(amount > 0, "zero amount");
        token.safeTransferFrom(msg.sender, address(this), amount);
        totalFunded += amount;
        emit Funded(msg.sender, amount);
    }

    function releaseToSender(uint256 amount) external whenNotPaused {
        require(isSource && msg.sender == operator, "unauthorized release");
        require(amount > 0, "zero amount");
        token.safeTransfer(msg.sender, amount);
    }

    function creditSettlement(uint256 amount) external whenNotPaused {
        require(!isSource && msg.sender == operator, "unauthorized settlement");
        require(amount > 0, "zero amount");
        token.safeTransferFrom(msg.sender, address(this), amount);
        emit SettlementCredited(amount);
    }
}
