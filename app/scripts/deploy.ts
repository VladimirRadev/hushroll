// One-step deploy of Hushroll on the official Zama cUSDCMock of NET, then point the app at it.
// usage (from app/, after `forge build` in the repo root):
//   NET=bsc DEPLOYER_KEY_FILE=~/key.txt npm run deploy
// forge script cannot deploy here (its gas simulation is about 7x below the FHE testnets), so this sends the
// creation tx with the node's own gas estimate and rewrites the `hushroll` address of NET in src/chain.ts.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, createWalletClient, encodeAbiParameters, getAddress, http, formatEther, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { NETS } from "../src/chain.ts";

const net = NETS[(process.env.NET ?? "bsc") as "sepolia" | "bsc"];
const key = readFileSync(process.env.DEPLOYER_KEY_FILE!, "utf8").trim();
const account = privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as Hex);
const transport = http(process.env.RPC_URL ?? net.rpc, { retryCount: 5, retryDelay: 2000 });
const pc = createPublicClient({ chain: net.viem, transport });
const wallet = createWalletClient({ account, chain: net.viem, transport });
const art = JSON.parse(readFileSync(new URL("../../out/Hushroll.sol/Hushroll.json", import.meta.url), "utf8"));

const balance = await pc.getBalance({ address: account.address });
console.log(`deployer ${account.address} has ${formatEther(balance)} ${net.viem.nativeCurrency.symbol} on ${net.key}`);
const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object, args: [net.cusdc] });
const r = await pc.waitForTransactionReceipt({ hash, timeout: 300_000 });
if (r.status !== "success" || !r.contractAddress) throw new Error(`deploy failed: ${hash}`);
console.log(`Hushroll ${r.contractAddress} (tx ${hash}, gas ${r.gasUsed}) ${net.explorer}/address/${r.contractAddress}`);

const file = new URL("../src/chain.ts", import.meta.url);
const src = readFileSync(file, "utf8");
const block = new RegExp(`(key: "${net.key}",[\\s\\S]*?hushroll: ")0x[0-9a-fA-F]{40}`);
if (!block.test(src)) throw new Error(`no hushroll address for ${net.key} in src/chain.ts`);
writeFileSync(file, src.replace(block, `$1${getAddress(r.contractAddress)}`));
// Publish the source on Sourcify (no API key). Non-fatal: the deployment stands either way.
try {
  const args = encodeAbiParameters([{ type: "address" }], [net.cusdc]);
  execFileSync("forge", ["verify-contract", r.contractAddress, "src/Hushroll.sol:Hushroll", "--verifier", "sourcify", "--chain", String(net.viem.id), "--constructor-args", args, "--watch"], {
    cwd: new URL("../..", import.meta.url),
    stdio: "inherit",
  });
} catch (e) {
  console.log(`Sourcify verification failed (${(e as Error).message}); retry: forge verify-contract ${r.contractAddress} src/Hushroll.sol:Hushroll --verifier sourcify --chain ${net.viem.id}`);
}
console.log(`src/chain.ts now points ${net.key} at ${r.contractAddress}. Next: NET=${net.key} npm run e2e, then npm run build and publish dist/.`);
