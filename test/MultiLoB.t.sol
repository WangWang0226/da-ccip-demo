// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Client} from "@chainlink/contracts-ccip/contracts/libraries/Client.sol";
import {IAny2EVMMessageReceiver} from "@chainlink/contracts-ccip/contracts/interfaces/IAny2EVMMessageReceiver.sol";
import {SharedCCIPSender} from "../src/SharedCCIPSender.sol";
import {SharedCCIPReceiver} from "../src/SharedCCIPReceiver.sol";
import {LoBVault} from "../src/LoBVault.sol";
import {SourceTUSD} from "../src/token/SourceTUSD.sol";
import {DestinationTUSD} from "../src/token/DestinationTUSD.sol";

contract FailingTUSD is DestinationTUSD {
    address public blockedRecipient;

    constructor() DestinationTUSD(msg.sender) {}

    function blockRecipient(address recipient) external {
        blockedRecipient = recipient;
    }

    function _update(address from, address to, uint256 value) internal override {
        require(to != blockedRecipient || to == address(0), "token transfer blocked");
        super._update(from, to, value);
    }
}

/// @dev Models the atomic token delivery + callback boundary, not Chainlink verification/consensus.
contract RouterMock {
    uint256 public fee = 0.01 ether;
    uint256 public nonce;
    bytes public lastData;
    bytes public lastReceiver;
    address public lastSender;
    address public lastToken;
    uint256 public lastAmount;
    mapping(bytes32 => uint8) public executionState;

    function isChainSupported(uint64) external pure returns (bool) {
        return true;
    }

    function getFee(uint64, Client.EVM2AnyMessage calldata) external view returns (uint256) {
        return fee;
    }

    function ccipSend(uint64, Client.EVM2AnyMessage calldata message) external payable returns (bytes32) {
        require(msg.value == fee && message.feeToken == address(0), "wrong fee");
        require(message.tokenAmounts.length == 1, "wrong token count");
        lastSender = msg.sender;
        lastData = message.data;
        lastReceiver = message.receiver;
        lastToken = message.tokenAmounts[0].token;
        lastAmount = message.tokenAmounts[0].amount;
        require(IERC20(lastToken).transferFrom(msg.sender, address(this), lastAmount), "pull failed");
        return keccak256(abi.encode(msg.sender, ++nonce));
    }

    function attemptDelivery(address receiver, Client.Any2EVMMessage calldata message) external returns (bool) {
        require(executionState[message.messageId] != 2, "already executed");
        try this.deliver(receiver, message) {
            executionState[message.messageId] = 2;
            return true;
        } catch {
            executionState[message.messageId] = 3;
            return false;
        }
    }

    function deliver(address receiver, Client.Any2EVMMessage calldata message) external {
        require(msg.sender == address(this), "only self");
        for (uint256 i; i < message.destTokenAmounts.length; ++i) {
            Client.EVMTokenAmount memory t = message.destTokenAmounts[i];
            require(IERC20(t.token).transfer(receiver, t.amount), "delivery failed");
        }
        IAny2EVMMessageReceiver(receiver).ccipReceive(message);
    }
}

contract ContractLoBAdmin {
    SharedCCIPSender internal sender;
    bool public attempted;
    bool public rejected;
    bool internal rejectRefund;

    constructor(bool rejectRefund_) {
        rejectRefund = rejectRefund_;
    }

    function initiate(SharedCCIPSender sender_) external payable {
        sender = sender_;
        sender.sendToLoB{value: msg.value}(3478487238524512106, 1, 100 ether, bytes32(uint256(1)));
    }

    receive() external payable {
        require(!rejectRefund, "reject refund");
        attempted = true;
        try sender.sendToLoB{value: 0.01 ether}(3478487238524512106, 1, 1 ether, bytes32(uint256(2))) {}
        catch {
            rejected = true;
        }
    }
}

contract MultiLoBTest is Test {
    uint64 internal constant SOURCE = 16015286601757825753;
    uint64 internal constant DESTINATION = 3478487238524512106;
    SourceTUSD internal sourceToken;
    FailingTUSD internal destToken;
    RouterMock internal router;
    SharedCCIPSender internal sender;
    SharedCCIPReceiver internal receiver;
    LoBVault[3] internal sourceVaults;
    LoBVault[3] internal destVaults;
    address[3] internal admins;

    function setUp() public {
        sourceToken = new SourceTUSD(address(this), address(this));
        destToken = new FailingTUSD();
        destToken.grantMintAndBurnRoles(address(this));
        router = new RouterMock();
        sender = new SharedCCIPSender(address(sourceToken), address(router), DESTINATION, address(this));
        receiver = new SharedCCIPReceiver(address(destToken), address(router), SOURCE, address(this));
        sender.setDestinationReceiver(address(receiver));
        receiver.setSourceSender(address(sender));
        for (uint8 id = 1; id <= 3; ++id) {
            uint256 index = id - 1;
            admins[index] = makeAddr(string.concat("LoB", vm.toString(id)));
            vm.deal(admins[index], 10 ether);
            sourceVaults[index] = new LoBVault(address(sourceToken), id, true, address(this), admins[index]);
            destVaults[index] = new LoBVault(address(destToken), id, false, address(this), admins[index]);
            sourceVaults[index].setOperator(address(sender));
            destVaults[index].setOperator(address(receiver));
            sender.configureLoB(id, address(sourceVaults[index]), admins[index]);
            receiver.configureLoB(id, address(destVaults[index]));
            sourceToken.approve(address(sourceVaults[index]), 1_000 ether);
            sourceVaults[index].fund(1_000 ether);
        }
        destToken.mint(address(router), 3_000 ether);
    }

    function _message(uint8 id, bytes32 txId, bytes32 messageId) internal view returns (Client.Any2EVMMessage memory) {
        Client.EVMTokenAmount[] memory tokens = new Client.EVMTokenAmount[](1);
        tokens[0] = Client.EVMTokenAmount(address(destToken), 100 ether);
        return Client.Any2EVMMessage(messageId, SOURCE, abi.encode(address(sender)), abi.encode(id, txId), tokens);
    }

    function _send(uint8 id, bytes32 txId) internal returns (bytes32) {
        uint256 fee = sender.estimateFee(DESTINATION, id, 100 ether, txId);
        vm.prank(admins[id - 1]);
        return sender.sendToLoB{value: fee}(DESTINATION, id, 100 ether, txId);
    }

    function _settle(uint8 id) internal {
        bytes32 txId = bytes32(uint256(id));
        bytes32 messageId = _send(id, txId);
        assertEq(abi.decode(router.lastReceiver(), (address)), address(receiver));
        assertEq(router.lastData(), abi.encode(id, txId));
        assertEq(router.lastSender(), address(sender));
        assertEq(router.lastToken(), address(sourceToken));
        assertEq(router.lastAmount(), 100 ether);
        vm.expectEmit(true, true, false, true, address(receiver));
        emit SharedCCIPReceiver.SettlementCompleted(txId, id, 100 ether, messageId, address(destVaults[id - 1]));
        assertTrue(router.attemptDelivery(address(receiver), _message(id, txId, messageId)));
        for (uint8 i = 1; i <= 3; ++i) {
            assertEq(sourceToken.balanceOf(address(sourceVaults[i - 1])), i == id ? 900 ether : 1_000 ether);
            assertEq(destToken.balanceOf(address(destVaults[i - 1])), i == id ? 100 ether : 0);
        }
        assertTrue(receiver.settledTransactionIds(txId));
        assertEq(sourceToken.allowance(address(sender), address(router)), 0);
        assertEq(destToken.allowance(address(receiver), address(destVaults[id - 1])), 0);
    }

    function testLoB1SettlesOnlyIntoLoB1() public {
        _settle(1);
    }

    function testLoB2SettlesOnlyIntoLoB2() public {
        _settle(2);
    }

    function testLoB3SettlesOnlyIntoLoB3() public {
        _settle(3);
    }

    function testLoB1CannotSpendLoB2Balance() public {
        vm.prank(admins[0]);
        vm.expectRevert("unauthorized LoB admin");
        sender.sendToLoB{value: 0.01 ether}(DESTINATION, 2, 100 ether, bytes32(uint256(1)));
        assertEq(sourceToken.balanceOf(address(sourceVaults[1])), 1_000 ether);
    }

    function testRejectsUnknownLoB() public {
        vm.expectRevert("unknown LoB");
        sender.sendToLoB(DESTINATION, 4, 1, bytes32(uint256(1)));
        Client.Any2EVMMessage memory m = _message(4, bytes32(uint256(1)), bytes32(uint256(2)));
        vm.prank(address(router));
        vm.expectRevert("unknown LoB");
        receiver.ccipReceive(m);
    }

    function testRejectsWrongSourceChain() public {
        Client.Any2EVMMessage memory m = _message(1, bytes32(uint256(1)), bytes32(uint256(2)));
        m.sourceChainSelector = DESTINATION;
        vm.prank(address(router));
        vm.expectRevert("invalid source chain");
        receiver.ccipReceive(m);
    }

    function testRejectsWrongSourceSenderAndMalformedSender() public {
        Client.Any2EVMMessage memory m = _message(1, bytes32(uint256(1)), bytes32(uint256(2)));
        m.sender = abi.encode(admins[0]);
        vm.prank(address(router));
        vm.expectRevert("invalid source sender");
        receiver.ccipReceive(m);
        m.sender = hex"00";
        vm.prank(address(router));
        vm.expectRevert("invalid source sender");
        receiver.ccipReceive(m);
    }

    function testRejectsCallsOutsideRouter() public {
        Client.Any2EVMMessage memory m = _message(1, bytes32(uint256(1)), bytes32(uint256(2)));
        vm.expectRevert();
        receiver.ccipReceive(m);
    }

    function testBusinessIdIsGlobalAcrossLoBsAndMessages() public {
        bytes32 txId = bytes32(uint256(1));
        bytes32 mid = _send(1, txId);
        vm.prank(admins[1]);
        vm.expectRevert("invalid transaction ID");
        sender.sendToLoB{value: 0.01 ether}(DESTINATION, 2, 1 ether, txId);
        assertTrue(router.attemptDelivery(address(receiver), _message(1, txId, mid)));
        Client.Any2EVMMessage memory m = _message(2, txId, bytes32(uint256(3)));
        vm.prank(address(router));
        vm.expectRevert("invalid transaction ID");
        receiver.ccipReceive(m);
    }

    function testRejectsDuplicateMessageEvenWithDifferentBusinessId() public {
        bytes32 mid = _send(1, bytes32(uint256(1)));
        assertTrue(router.attemptDelivery(address(receiver), _message(1, bytes32(uint256(1)), mid)));
        Client.Any2EVMMessage memory m = _message(2, bytes32(uint256(2)), mid);
        vm.prank(address(router));
        vm.expectRevert("duplicate message");
        receiver.ccipReceive(m);
    }

    function testRejectsWrongTokenAndMultipleTokens() public {
        Client.Any2EVMMessage memory m = _message(1, bytes32(uint256(1)), bytes32(uint256(2)));
        m.destTokenAmounts[0].token = address(sourceToken);
        vm.prank(address(router));
        vm.expectRevert("wrong token");
        receiver.ccipReceive(m);
        m.destTokenAmounts = new Client.EVMTokenAmount[](2);
        vm.prank(address(router));
        vm.expectRevert("wrong token");
        receiver.ccipReceive(m);
    }

    function testInsufficientFeeDoesNotConsumeBusinessId() public {
        vm.prank(admins[0]);
        vm.expectRevert("insufficient CCIP fee");
        sender.sendToLoB{value: 1}(DESTINATION, 1, 1 ether, bytes32(uint256(1)));
        assertFalse(sender.usedTransactionIds(bytes32(uint256(1))));
    }

    function testInsufficientVaultBalanceRollsBackBusinessId() public {
        vm.prank(admins[0]);
        vm.expectRevert();
        sender.sendToLoB{value: 0.01 ether}(DESTINATION, 1, 1_001 ether, bytes32(uint256(1)));
        assertFalse(sender.usedTransactionIds(bytes32(uint256(1))));
        assertEq(sourceToken.balanceOf(address(sender)), 0);
    }

    function testVaultTransferFailureRollsBackAndSameMessageCanRetry() public {
        bytes32 txId = bytes32(uint256(1));
        bytes32 mid = _send(1, txId);
        Client.Any2EVMMessage memory m = _message(1, txId, mid);
        destToken.blockRecipient(address(destVaults[0]));
        assertFalse(router.attemptDelivery(address(receiver), m));
        assertEq(router.executionState(mid), 3);
        assertFalse(receiver.settledTransactionIds(txId));
        assertFalse(receiver.processedMessages(mid));
        assertEq(destToken.balanceOf(address(receiver)), 0);
        assertEq(destToken.balanceOf(address(router)), 3_000 ether);
        destToken.blockRecipient(address(0));
        assertTrue(router.attemptDelivery(address(receiver), m));
        assertEq(router.executionState(mid), 2);
        assertEq(destToken.balanceOf(address(destVaults[0])), 100 ether);
    }

    function testPausedReceiverAndVaultCanBeUnpausedThenRetried() public {
        bytes32 mid = _send(1, bytes32(uint256(1)));
        Client.Any2EVMMessage memory m = _message(1, bytes32(uint256(1)), mid);
        receiver.setPaused(true);
        assertFalse(router.attemptDelivery(address(receiver), m));
        receiver.setPaused(false);
        vm.prank(admins[0]);
        destVaults[0].setPaused(true);
        assertFalse(router.attemptDelivery(address(receiver), m));
        destVaults[0].setPaused(false);
        assertTrue(router.attemptDelivery(address(receiver), m));
    }

    function testRejectsWrongRouteZeroAmountAndZeroBusinessId() public {
        vm.expectRevert("invalid route");
        sender.sendToLoB(SOURCE, 1, 1, bytes32(uint256(1)));
        vm.expectRevert("zero amount");
        sender.sendToLoB(DESTINATION, 1, 0, bytes32(uint256(1)));
        vm.expectRevert("invalid transaction ID");
        sender.sendToLoB(DESTINATION, 1, 1, bytes32(0));
    }

    function testOnlyDAAdminCanChangeMappingsOrRoutes() public {
        vm.startPrank(admins[0]);
        vm.expectRevert();
        sender.setDestinationReceiver(admins[0]);
        vm.expectRevert();
        receiver.setSourceSender(admins[0]);
        vm.expectRevert();
        sourceVaults[0].setOperator(admins[0]);
        vm.expectRevert();
        sender.configureLoB(2, address(sourceVaults[1]), admins[0]);
        vm.stopPrank();
    }

    function testMappingsCannotMixLoBVaultsOrChainSides() public {
        vm.expectRevert("invalid vault");
        sender.configureLoB(1, address(sourceVaults[1]), admins[0]);
        vm.expectRevert("invalid vault");
        receiver.configureLoB(1, address(destVaults[1]));
        vm.expectRevert("invalid vault");
        sender.configureLoB(1, address(destVaults[0]), admins[0]);
    }

    function testDirectVaultReleaseIsRejectedEvenForLoBAdmin() public {
        vm.prank(admins[0]);
        vm.expectRevert("unauthorized release");
        sourceVaults[0].releaseToSender(1 ether);
    }

    function testFeeOverpaymentIsRefunded() public {
        uint256 beforeBalance = admins[0].balance;
        vm.prank(admins[0]);
        sender.sendToLoB{value: 1 ether}(DESTINATION, 1, 100 ether, bytes32(uint256(1)));
        assertEq(beforeBalance - admins[0].balance, router.fee());
        assertEq(address(sender).balance, 0);
    }

    function testRefundCallbackCannotReenterSender() public {
        ContractLoBAdmin admin = new ContractLoBAdmin(false);
        sender.configureLoB(1, address(sourceVaults[0]), address(admin));
        admin.initiate{value: 0.02 ether}(sender);
        assertTrue(admin.attempted());
        assertTrue(admin.rejected());
        assertEq(router.nonce(), 1);
        assertFalse(sender.usedTransactionIds(bytes32(uint256(2))));
    }

    function testRejectingRefundRollsBackEntireSend() public {
        ContractLoBAdmin admin = new ContractLoBAdmin(true);
        sender.configureLoB(1, address(sourceVaults[0]), address(admin));
        vm.expectRevert("fee refund failed");
        admin.initiate{value: 0.02 ether}(sender);
        assertFalse(sender.usedTransactionIds(bytes32(uint256(1))));
        assertEq(sourceToken.balanceOf(address(sourceVaults[0])), 1_000 ether);
        assertEq(router.nonce(), 0);
    }

    function testSenderAndSourceVaultPauseRejectTransfers() public {
        sender.setPaused(true);
        vm.prank(admins[0]);
        vm.expectRevert();
        sender.sendToLoB{value: 0.01 ether}(DESTINATION, 1, 1 ether, bytes32(uint256(1)));
        sender.setPaused(false);
        sourceVaults[0].setPaused(true);
        vm.prank(admins[0]);
        vm.expectRevert();
        sender.sendToLoB{value: 0.01 ether}(DESTINATION, 1, 1 ether, bytes32(uint256(1)));
        assertFalse(sender.usedTransactionIds(bytes32(uint256(1))));
    }

    function testFuzzLoBIsolation(uint8 rawId, uint96 rawAmount) public {
        uint8 id = uint8(bound(rawId, 1, 3));
        uint256 amount = bound(rawAmount, 1, 1_000 ether);
        vm.prank(admins[id - 1]);
        sender.sendToLoB{value: 0.01 ether}(DESTINATION, id, amount, bytes32(uint256(1)));
        for (uint8 i = 1; i <= 3; ++i) {
            assertEq(sourceToken.balanceOf(address(sourceVaults[i - 1])), i == id ? 1_000 ether - amount : 1_000 ether);
        }
    }
}
