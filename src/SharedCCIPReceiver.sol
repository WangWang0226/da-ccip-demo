// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AccessControl, IAccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeERC20, IERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {CCIPReceiver} from "@chainlink/contracts-ccip/contracts/applications/CCIPReceiver.sol";
import {Client} from "@chainlink/contracts-ccip/contracts/libraries/Client.sol";
import {LoBVault} from "./LoBVault.sol";

/// @notice Authenticates CCIP delivery and atomically credits the matching destination LoB vault.
contract SharedCCIPReceiver is CCIPReceiver, AccessControl, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable token;
    uint64 public immutable sourceChainSelector;
    address public sourceSender;
    mapping(uint8 => address) public destinationVaults;
    mapping(bytes32 => bool) public settledTransactionIds;
    mapping(bytes32 => bool) public processedMessages;

    event SourceSenderSet(address sender);
    event LoBConfigured(uint8 indexed lobId, address vault);
    event SettlementCompleted(
        bytes32 indexed transactionId, uint8 indexed lobId, uint256 amount, bytes32 messageId, address destinationVault
    );

    constructor(address token_, address router_, uint64 source_, address admin) CCIPReceiver(router_) {
        require(token_.code.length > 0 && router_.code.length > 0 && admin != address(0), "invalid address");
        require(source_ != 0, "invalid selector");
        token = IERC20(token_);
        sourceChainSelector = source_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    function supportsInterface(bytes4 interfaceId) public pure override(CCIPReceiver, AccessControl) returns (bool) {
        return interfaceId == type(IAccessControl).interfaceId || CCIPReceiver.supportsInterface(interfaceId);
    }

    function setSourceSender(address sender) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(sender != address(0), "invalid sender");
        sourceSender = sender;
        emit SourceSenderSet(sender);
    }

    function configureLoB(uint8 id, address vault) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(id >= 1 && id <= 3, "invalid LoB");
        LoBVault v = LoBVault(vault);
        require(address(v.token()) == address(token) && v.lobId() == id && !v.isSource(), "invalid vault");
        require(v.operator() == address(this), "wrong operator");
        destinationVaults[id] = vault;
        emit LoBConfigured(id, vault);
    }

    function setPaused(bool value) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (value) _pause();
        else _unpause();
    }

    function _ccipReceive(Client.Any2EVMMessage memory message) internal override nonReentrant whenNotPaused {
        require(message.sourceChainSelector == sourceChainSelector, "invalid source chain");
        require(
            sourceSender != address(0) && message.sender.length == 32
                && abi.decode(message.sender, (address)) == sourceSender,
            "invalid source sender"
        );
        require(message.messageId != bytes32(0) && !processedMessages[message.messageId], "duplicate message");
        require(message.data.length == 64, "invalid payload");
        (uint8 id, bytes32 transactionId) = abi.decode(message.data, (uint8, bytes32));
        address vault = destinationVaults[id];
        require(vault != address(0), "unknown LoB");
        require(transactionId != bytes32(0) && !settledTransactionIds[transactionId], "invalid transaction ID");
        require(
            message.destTokenAmounts.length == 1 && message.destTokenAmounts[0].token == address(token), "wrong token"
        );
        uint256 amount = message.destTokenAmounts[0].amount;
        require(amount > 0, "zero amount");
        processedMessages[message.messageId] = true;
        settledTransactionIds[transactionId] = true;
        token.forceApprove(vault, amount);
        LoBVault(vault).creditSettlement(amount);
        token.forceApprove(vault, 0);
        // forge-lint: disable-next-line(reentrancy-events) -- the nonReentrant lock spans creditSettlement and this event.
        emit SettlementCompleted(transactionId, id, amount, message.messageId, vault);
    }
}
