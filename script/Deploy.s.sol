// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Script, console} from "forge-std/Script.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {Hushroll} from "../src/Hushroll.sol";

/// @notice Deploys Hushroll on the official Zama cUSDCMock of the current chain.
/// forge script script/Deploy.s.sol --rpc-url $RPC_URL --private-key $PK --broadcast
contract Deploy is Script {
    // Zama confidential token registry, docs.zama.org (ERC-7984 wrapper of the public-mint USDCMock)
    address constant CUSDC_BSC_TESTNET = 0xbD875FBC6048461f703691793049Da082CeF9e78;
    address constant CUSDC_SEPOLIA = 0x7c5BF43B851c1dff1a4feE8dB225b87f2C223639;

    function run() external returns (Hushroll payroll) {
        address token = block.chainid == 97 ? CUSDC_BSC_TESTNET : block.chainid == 11155111 ? CUSDC_SEPOLIA : address(0);
        require(token != address(0), "unsupported chain");
        vm.startBroadcast();
        payroll = new Hushroll(IERC7984(token));
        vm.stopBroadcast();
        console.log("Hushroll", address(payroll), "token", token);
    }
}
