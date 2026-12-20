// Network constants shared by the web app and the end-to-end script.
import { bscTestnet as bscViem, sepolia as sepoliaViem } from "viem/chains";
import { bscTestnet as bscFhe, sepolia as sepoliaFhe } from "@zama-fhe/sdk/chains";
import { parseAbi } from "viem";
import hushrollAbi from "./hushroll.abi.json" with { type: "json" };

export { hushrollAbi };

export type Net = {
  key: "bsc" | "sepolia";
  viem: typeof bscViem | typeof sepoliaViem;
  fhe: typeof bscFhe | typeof sepoliaFhe;
  rpc: string;
  explorer: string;
  hushroll: `0x${string}`;
  cusdc: `0x${string}`; // official Zama cUSDCMock (ERC-7984 wrapper)
  usdc: `0x${string}`; // its public-mint USDCMock underlying
};

export const NETS: Record<Net["key"], Net> = {
  bsc: {
    key: "bsc",
    viem: bscViem,
    fhe: bscFhe,
    rpc: "https://bsc-testnet.bnbchain.org",
    explorer: "https://testnet.bscscan.com",
    hushroll: "0x0000000000000000000000000000000000000000",
    cusdc: "0xbD875FBC6048461f703691793049Da082CeF9e78",
    usdc: "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC",
  },
  sepolia: {
    key: "sepolia",
    viem: sepoliaViem,
    fhe: sepoliaFhe,
    rpc: "https://ethereum-sepolia-rpc.publicnode.com",
    explorer: "https://sepolia.etherscan.io",
    hushroll: "0x3f014d65DF6D41dcB2ac65854c2836aF7380E98C",
    cusdc: "0x7c5BF43B851c1dff1a4feE8dB225b87f2C223639",
    usdc: "0x9b5Cd13b8eFbB58Dc25A05CF411D8056058aDFfF",
  },
};

export const tokenAbi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
  "function wrap(address to, uint256 amount) returns (bytes32)",
  "function setOperator(address operator, uint48 until)",
  "function isOperator(address holder, address spender) view returns (bool)",
  "function confidentialBalanceOf(address) view returns (bytes32)",
]);

export const USDC_DECIMALS = 6;
