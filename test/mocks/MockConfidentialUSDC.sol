// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";

/// @notice Test stand-in for the official cUSDCMock: OpenZeppelin's ERC-7984 plus a clear-amount mint.
contract MockConfidentialUSDC is ZamaMultiChainConfig, ERC7984 {
    constructor() ERC7984("Confidential USDC (Mock)", "cUSDCMock", "") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint64 amount) external {
        _mint(to, FHE.asEuint64(amount));
    }
}
