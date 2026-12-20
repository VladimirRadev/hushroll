// Measures runPayroll gas on the live chain (node's eth_estimateGas) for 2..MAX staff.
// usage: NET=sepolia EMPLOYER_KEY_FILE=... node --experimental-strip-types scripts/gas-curve.ts
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, parseEventLogs, type Hex } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { ZamaSDK, MemoryStorage } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/viem";
import { node } from "@zama-fhe/sdk/node";
import { NETS, hushrollAbi } from "../src/chain.ts";

const net = NETS[(process.env.NET ?? "sepolia") as "sepolia" | "bsc"];
const account = privateKeyToAccount(readFileSync(process.env.EMPLOYER_KEY_FILE!, "utf8").trim() as Hex);
const transport = http(net.rpc);
const publicClient = createPublicClient({ chain: net.viem, transport });
const walletClient = createWalletClient({ account, chain: net.viem, transport });
const sdk = new ZamaSDK(createConfig({ chains: [net.fhe], publicClient, walletClient, storage: new MemoryStorage(), relayers: { [net.fhe.id]: node() } } as never));
const max = Number(process.env.MAX ?? 12);

const send = async (functionName: string, args: unknown[]) => {
  const hash = await walletClient.writeContract({ address: net.hushroll, abi: hushrollAbi, functionName, args } as never);
  const r = await publicClient.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${functionName} failed ${hash}`);
  return r;
};
const created = await send("createCompany", ["Gas curve", "0x0000000000000000000000000000000000000000"]);
const id = (parseEventLogs({ abi: hushrollAbi as any, logs: created.logs, eventName: "CompanyCreated" }) as any[])[0].args.companyId;
for (let n = 1; n <= max; n++) {
  const who = privateKeyToAccount(generatePrivateKey()).address;
  const { encryptedValues, inputProof } = await sdk.encrypt({ values: [{ value: 1000n * 10n ** 6n, type: "euint64" }], contractAddress: net.hushroll, userAddress: account.address } as never);
  const r = await send("addEmployee", [id, who, encryptedValues[0], inputProof]);
  if (n < 2) continue; // a run needs MIN_EMPLOYEES = 2
  let gas = 0n;
  for (let i = 1; !gas; i++) {
    // publicnode is load-balanced: a lagging node may not have the block yet.
    try { gas = await publicClient.estimateContractGas({ address: net.hushroll, abi: hushrollAbi, functionName: "runPayroll", args: [id], account, blockNumber: r.blockNumber } as never); }
    catch (e) { if (i === 10) throw e; await new Promise((res) => setTimeout(res, 3000)); }
  }
  console.log(`staff=${n} runPayroll gas=${gas}`);
}
if (process.env.RUN) {
  // Pay the full company for real, so the cap is proven by a mined transaction, not only an estimate.
  const r = await send("runPayroll", [id]);
  console.log(`full payroll (${max} staff): ${r.transactionHash} gasUsed=${r.gasUsed}`);
}
process.exit(0);
