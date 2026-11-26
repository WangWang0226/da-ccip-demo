// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {SharedCCIPSender} from "../src/SharedCCIPSender.sol";
import {SharedCCIPReceiver} from "../src/SharedCCIPReceiver.sol";
import {BaseDeployment} from "./BaseDeployment.s.sol";

/// @notice Connects the shared endpoints after both chains have been deployed.
contract ConfigureApplication is BaseDeployment {
    function run() public virtual {
        bool source = _isSource();
        Deployment memory local = _load(source);
        Deployment memory remote = _load(!source);
        _checkCode(local.endpoint);
        require(remote.endpoint != address(0), "deploy remote application first");
        _startBroadcast();
        if (source) {
            SharedCCIPSender sender = SharedCCIPSender(local.endpoint);
            address current = sender.destinationReceiver();
            require(
                current == address(0) || current == remote.endpoint, "receiver differs; explicit migration required"
            );
            if (current == address(0)) sender.setDestinationReceiver(remote.endpoint);
        } else {
            SharedCCIPReceiver receiver = SharedCCIPReceiver(local.endpoint);
            address current = receiver.sourceSender();
            require(current == address(0) || current == remote.endpoint, "sender differs; explicit migration required");
            if (current == address(0)) receiver.setSourceSender(remote.endpoint);
        }
        vm.stopBroadcast();
        _outcome();
    }
}
