// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeERC20, IERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IRouterClient} from "@chainlink/contracts-ccip/contracts/interfaces/IRouterClient.sol";
import {Client} from "@chainlink/contracts-ccip/contracts/libraries/Client.sol";
import {LoBVault} from "./LoBVault.sol";

/// @notice Sends one configured token from each authorized LoB to a single trusted destination.
contract SharedCCIPSender is AccessControl, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable token;
    IRouterClient public immutable router;
    uint64 public immutable destinationChainSelector;
    address public destinationReceiver;
    uint256 public receiverGasLimit = 350_000;
    mapping(uint8 => address) public sourceVaults;
    mapping(uint8 => address) public lobAdmins;
    mapping(bytes32 => bool) public usedTransactionIds;
    mapping(bytes32 => bytes32) public messageIds;

    event LoBConfigured(uint8 indexed lobId, address vault, address admin);
    event DestinationReceiverSet(address receiver);
    event ReceiverGasLimitSet(uint256 gasLimit);
    event TransferInitiated(bytes32 indexed transactionId, uint8 indexed lobId, uint256 amount, bytes32 messageId);

    constructor(address token_, address router_, uint64 destination_, address admin) {
        require(token_.code.length > 0 && router_.code.length > 0 && admin != address(0), "invalid address");
        require(destination_ != 0, "invalid selector");
        token = IERC20(token_);
        router = IRouterClient(router_);
        destinationChainSelector = destination_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    function setDestinationReceiver(address receiver) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(receiver != address(0), "invalid receiver");
        destinationReceiver = receiver;
        emit DestinationReceiverSet(receiver);
    }

    function configureLoB(uint8 id, address vault, address admin) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(id >= 1 && id <= 3 && admin != address(0), "invalid LoB");
        LoBVault v = LoBVault(vault);
        require(address(v.token()) == address(token) && v.lobId() == id && v.isSource(), "invalid vault");
        require(v.operator() == address(this), "wrong operator");
        sourceVaults[id] = vault;
        lobAdmins[id] = admin;
        emit LoBConfigured(id, vault, admin);
    }

    function setReceiverGasLimit(uint256 limit) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(limit >= 100_000 && limit <= 2_000_000, "invalid gas limit");
        receiverGasLimit = limit;
        emit ReceiverGasLimitSet(limit);
    }

    function setPaused(bool value) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (value) _pause();
        else _unpause();
    }

    function estimateFee(uint64 destination, uint8 id, uint256 amount, bytes32 transactionId)
        external
        view
        returns (uint256)
    {
        _validate(destination, id, amount, transactionId);
        return router.getFee(destination, _message(id, amount, transactionId));
    }

    function sendToLoB(uint64 destination, uint8 id, uint256 amount, bytes32 transactionId)
        external
        payable
        nonReentrant
        whenNotPaused
        returns (bytes32 messageId)
    {
        _validate(destination, id, amount, transactionId);
        require(msg.sender == lobAdmins[id], "unauthorized LoB admin");
        Client.EVM2AnyMessage memory message = _message(id, amount, transactionId);
        uint256 fee = router.getFee(destination, message);
        require(msg.value >= fee, "insufficient CCIP fee");
        usedTransactionIds[transactionId] = true;
        // forge-lint: disable-next-line(reentrancy-no-eth) -- nonReentrant holds the lock through vault/router calls.
        LoBVault(sourceVaults[id]).releaseToSender(amount);
        token.forceApprove(address(router), amount);
        messageId = router.ccipSend{value: fee}(destination, message);
        token.forceApprove(address(router), 0);
        messageIds[transactionId] = messageId;
        if (msg.value > fee) {
            // forge-lint: disable-next-line(reentrancy-eth) -- refund callbacks run while the nonReentrant lock is held.
            (bool refunded,) = msg.sender.call{value: msg.value - fee}("");
            require(refunded, "fee refund failed");
        }
        // forge-lint: disable-next-line(reentrancy-events) -- nonReentrant prevents nested sends from reordering events.
        emit TransferInitiated(transactionId, id, amount, messageId);
    }

    function _validate(uint64 destination, uint8 id, uint256 amount, bytes32 transactionId) internal view {
        require(destination == destinationChainSelector && destinationReceiver != address(0), "invalid route");
        require(sourceVaults[id] != address(0), "unknown LoB");
        require(amount > 0, "zero amount");
        require(transactionId != bytes32(0) && !usedTransactionIds[transactionId], "invalid transaction ID");
    }

    function _message(uint8 id, uint256 amount, bytes32 transactionId)
        internal
        view
        returns (Client.EVM2AnyMessage memory)
    {
        Client.EVMTokenAmount[] memory tokens = new Client.EVMTokenAmount[](1);
        tokens[0] = Client.EVMTokenAmount({token: address(token), amount: amount});
        return Client.EVM2AnyMessage({
            receiver: abi.encode(destinationReceiver),
            data: abi.encode(id, transactionId),
            tokenAmounts: tokens,
            feeToken: address(0),
            extraArgs: Client._argsToBytes(
                Client.GenericExtraArgsV2({gasLimit: receiverGasLimit, allowOutOfOrderExecution: true})
            )
        });
    }
}
