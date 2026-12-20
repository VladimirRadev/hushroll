// End-to-end run of Hushroll against the live Zama testnet relayer.
// usage: NET=sepolia|bsc EMPLOYER_KEY_FILE=... DEMO_KEYS=... node --experimental-strip-types scripts/e2e.ts
// Writes every tx hash and decrypted value to scripts/out/e2e-<net>.json.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createPublicClient, createWalletClient, http, parseEventLogs, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ZamaSDK, MemoryStorage } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/viem";
import { node } from "@zama-fhe/sdk/node";
import { NETS, hushrollAbi, tokenAbi } from "../src/chain.ts";

const net = NETS[(process.env.NET ?? "sepolia") as "sepolia" | "bsc"];
const hushroll = (process.env.HUSHROLL as Hex) ?? net.hushroll;
const employerKey = readFileSync(process.env.EMPLOYER_KEY_FILE!, "utf8").trim() as Hex;
const demo = JSON.parse(readFileSync(process.env.DEMO_KEYS!, "utf8"));
const transport = http(net.rpc);
const publicClient = createPublicClient({ chain: net.viem, transport });
const log: Record<string, unknown> = { net: net.key, hushroll, startedAt: new Date().toISOString() };

function role(key: Hex) {
  const account = privateKeyToAccount(key);
  const walletClient = createWalletClient({ account, chain: net.viem, transport });
  const sdk = new ZamaSDK(
    createConfig({
      chains: [net.fhe],
      publicClient,
      walletClient,
      storage: new MemoryStorage(),
      relayers: { [net.fhe.id]: node() },
    } as never),
  );
  return { account, walletClient, sdk, addr: account.address };
}

const employer = role(employerKey);
const alice = role(demo.alice.key);
const bob = role(demo.bob.key);
const auditor = role(demo.auditor.key);
const lender = role(demo.lender.key);

// The public RPC is load-balanced: pin reads to the block of our last receipt so a lagging node cannot serve stale state.
let lastBlock = 0n;
async function send(who: ReturnType<typeof role>, label: string, req: any) {
  const hash = await who.walletClient.writeContract({ ...req, account: who.account, chain: net.viem });
  const r = await publicClient.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${label} failed: ${hash}`);
  lastBlock = r.blockNumber;
  console.log(`${label}: ${hash} gas=${r.gasUsed}`);
  log[label] = { hash, gas: r.gasUsed.toString() };
  return r;
}

const read = (functionName: string, args: unknown[]) =>
  publicClient.readContract({ address: hushroll, abi: hushrollAbi, functionName, args, blockNumber: lastBlock } as never) as Promise<any>;

// The relayer reads the ACL from its own node, which can lag the block we just mined: retry briefly.
async function retry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let i = 1; ; i++) {
    try { return await fn(); }
    catch (e) { if (i === 10) throw e; console.log(`${label} not ready (try ${i}), waiting 6 s`); await new Promise((r) => setTimeout(r, 6000)); }
  }
}

const M = 1_000_000n; // 6 decimals
const SAL = { alice: 4200n * M, bob: 3100n * M };

// 1. Employer funds itself with cUSDC and lets Hushroll pull salaries.
const fund = 20_000n * M;
await send(employer, "mintUSDC", { address: net.usdc, abi: tokenAbi, functionName: "mint", args: [employer.addr, fund] });
await send(employer, "approveWrap", { address: net.usdc, abi: tokenAbi, functionName: "approve", args: [net.cusdc, fund] });
await send(employer, "wrap", { address: net.cusdc, abi: tokenAbi, functionName: "wrap", args: [employer.addr, fund] });
const until = Math.floor(Date.now() / 1000) + 30 * 86400;
await send(employer, "setOperator", { address: net.cusdc, abi: tokenAbi, functionName: "setOperator", args: [hushroll, until] });

// 2. Company with an auditor and two encrypted salaries.
const created = await send(employer, "createCompany", {
  address: hushroll, abi: hushrollAbi, functionName: "createCompany", args: ["Acme Labs", auditor.addr],
});
const eventArg = (r: any, eventName: string, arg: string) =>
  (parseEventLogs({ abi: hushrollAbi as any, logs: r.logs, eventName }) as any[])[0].args[arg] as bigint;
const companyId = eventArg(created, "CompanyCreated", "companyId");
log.companyId = companyId.toString();
log.createdBlock = created.blockNumber.toString();

for (const [name, who] of [["alice", alice], ["bob", bob]] as const) {
  const { encryptedValues, inputProof } = await employer.sdk.encrypt({
    values: [{ value: SAL[name], type: "euint64" }],
    contractAddress: hushroll,
    userAddress: employer.addr,
  } as never);
  await send(employer, `addEmployee_${name}`, {
    address: hushroll, abi: hushrollAbi, functionName: "addEmployee",
    args: [companyId, who.addr, encryptedValues[0], inputProof],
  });
}

// 3. One payroll run pays both in a single transaction.
await send(employer, "runPayroll", { address: hushroll, abi: hushrollAbi, functionName: "runPayroll", args: [companyId] });

// 4. Who can decrypt what.
const [, aliceSalary, alicePaid] = await read("employment", [companyId, alice.addr]);
const [, , , , , totalPaid] = await read("company", [companyId]);
const aliceBal = await publicClient.readContract({ address: net.cusdc, abi: tokenAbi, functionName: "confidentialBalanceOf", args: [alice.addr], blockNumber: lastBlock });

const d1: any = await retry("user decrypt", () => alice.sdk.decryption.decryptValues([
  { encryptedValue: aliceSalary, contractAddress: hushroll },
  { encryptedValue: alicePaid, contractAddress: hushroll },
  { encryptedValue: aliceBal, contractAddress: net.cusdc },
] as never));
log.alice = { salary: String(d1[aliceSalary]), paid: String(d1[alicePaid]), balance: String(d1[aliceBal]) };
console.log("alice decrypts", log.alice);

const d2: any = await retry("auditor decrypt", () => auditor.sdk.decryption.decryptValues([{ encryptedValue: totalPaid, contractAddress: hushroll }] as never));
log.auditorTotal = String(d2[totalPaid]);
console.log("auditor decrypts company total", log.auditorTotal);

try {
  await auditor.sdk.decryption.decryptValues([{ encryptedValue: aliceSalary, contractAddress: hushroll }] as never);
  log.auditorSalary = "DECRYPTED (BUG)";
} catch (e) {
  log.auditorSalary = `refused: ${(e as Error).message.slice(0, 120)}`;
}
console.log("auditor tries alice's salary:", log.auditorSalary);

// 5. Alice proves "salary >= 4000" to a lender; lender verifies the KMS signatures on-chain.
const threshold = 4000n * M;
const req = await send(alice, "requestIncomeProof", {
  address: hushroll, abi: hushrollAbi, functionName: "requestIncomeProof", args: [companyId, threshold],
});
const proofId = eventArg(req, "IncomeProofRequested", "proofId");
const proof = await read("incomeProof", [proofId]);
const pub: any = await retry("public decrypt", () => lender.sdk.decryption.decryptPublicValuesWithProof([proof.encryptedResult] as never));
console.log("public result", pub.clearValues[proof.encryptedResult]);
await send(lender, "verifyIncomeProof", {
  address: hushroll, abi: hushrollAbi, functionName: "verifyIncomeProof",
  args: [proofId, pub.abiEncodedClearValues, pub.decryptionProof],
});
const verified = await read("incomeProof", [proofId]);
log.incomeProof = { id: proofId.toString(), threshold: threshold.toString(), meets: verified.meetsThreshold, requestBlock: req.blockNumber.toString() };
console.log("verified on-chain:", log.incomeProof);

const ok =
  log.alice && (log.alice as any).salary === String(SAL.alice) && BigInt((log.alice as any).balance) >= SAL.alice &&
  log.auditorTotal === String(SAL.alice + SAL.bob) && String(log.auditorSalary).startsWith("refused") && verified.meetsThreshold === true;
log.ok = ok;
mkdirSync(new URL("./out/", import.meta.url), { recursive: true });
writeFileSync(new URL(`./out/e2e-${net.key}.json`, import.meta.url), JSON.stringify(log, null, 1));
console.log(ok ? "E2E OK" : "E2E MISMATCH");
process.exit(ok ? 0 : 1);
