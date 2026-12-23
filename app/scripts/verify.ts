// Re-checks the public evidence log against the chain and the Zama KMS. Needs no key and no ETH from you:
// it signs decryption requests with the public test accounts of src/demo.ts, which the usage run paid.
// usage: npm run verify   (NET=sepolia by default; FAST=1 skips the live decryptions; LOG=<file> checks another log)
import { readFileSync } from "node:fs";
import { createPublicClient, http, parseAbi, parseAbiItem, parseEventLogs, decodeFunctionData, encodeAbiParameters, pad, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createWalletClient } from "viem";
import { ZamaSDK, MemoryStorage } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/viem";
import { node } from "@zama-fhe/sdk/node";
import { NETS, hushrollAbi, tokenAbi } from "../src/chain.ts";
import { demoKey } from "../src/demo.ts";

const net = NETS[(process.env.NET ?? "sepolia") as "sepolia" | "bsc"];
const FAST = !!process.env.FAST;
const transport = http(net.rpc, { retryCount: 5, retryDelay: 2000 });
const pc = createPublicClient({ chain: net.viem, transport });
const transferEvent = parseAbiItem("event ConfidentialTransfer(address indexed from, address indexed to, bytes32 indexed amount)");
const aclAbi = parseAbi(["function isAllowed(bytes32 handle, address account) view returns (bool)"]);
const kmsAbi = parseAbi(["function verifyDecryptionEIP712KMSSignatures(bytes32[] handlesList, bytes decryptedResult, bytes decryptionProof) returns (bool)"]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = readFileSync(process.env.LOG ?? new URL(`../../docs/evidence/usage-${net.key}.jsonl`, import.meta.url), "utf8")
  .trim().split("\n").map((l) => JSON.parse(l));

let pass = 0, forgedLive = 0, refusedLive = 0;
const fails: string[] = [];
function check(ok: boolean, what: string) {
  if (ok) pass++;
  else { fails.push(what); console.log(`  FAIL ${what}`); }
}
async function retry<T>(fn: () => Promise<T>, tries = 8): Promise<T> {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) { if (i >= tries) throw e; await sleep(5000); }
  }
}
async function inChunks<T>(items: T[], size: number, fn: (x: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}

const sdks = new Map<string, ZamaSDK>();
function sdkFor(label: string) {
  if (!sdks.has(label)) {
    const account = privateKeyToAccount(demoKey(label));
    const walletClient = createWalletClient({ account, chain: net.viem, transport });
    sdks.set(label, new ZamaSDK(createConfig({ chains: [net.fhe], publicClient: pc, walletClient, storage: new MemoryStorage(), relayers: { [net.fhe.id]: node() } } as never)));
  }
  return sdks.get(label)!;
}
const decrypt = async (label: string, items: { handle: Hex; contract: Hex }[]) => {
  const out: any = await retry(() => sdkFor(label).decryption.decryptValues(items.map((x) => ({ encryptedValue: x.handle, contractAddress: x.contract })) as never));
  return items.map((x) => BigInt(out[x.handle]));
};

console.log(`Hushroll evidence check on ${net.key}: contract ${net.hushroll}, ${log.length} log lines`);

// 1. Every logged step succeeded when it ran.
const bad = log.filter((r) => r.ok === false);
check(bad.length === 0, `${bad.length} logged steps failed: ${bad.map((r) => r.kind).join(", ")}`);
const count = (k: string) => log.filter((r) => r.kind === k).length;
// The log agrees with itself: what each role decrypted is what the script expected.
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
for (const r of log) {
  if (r.kind === "runChecked") check(same(r.auditor.decrypted, r.auditor.expected) && same(r.employee.decrypted, r.employee.expected), `run ${r.companyId}/${r.run}: logged decryptions differ from the expected values`);
  if (r.kind === "employeeChecked") check(same(r.decrypted, r.expected), `${r.label}: logged decryption differs from the expected values`);
  if (r.kind === "proofChecked") check(r.relayerAnswer === r.expected && r.onChain === r.expected, `proof #${r.proofId}: logged answers differ`);
}
const labelOf = new Map<string, string>(log.filter((r) => r.employeeLabel).map((r) => [r.employee.toLowerCase(), r.employeeLabel]));

// 2. Every transaction exists on-chain, succeeded, came from the logged account and went to the right contract.
const target: Record<string, Hex> = { mintUSDC: net.usdc, approveWrap: net.usdc, wrap: net.cusdc, setOperator: net.cusdc };
const txs = log.filter((r) => r.tx && r.kind !== "runChecked" && r.kind !== "proofChecked");
const receipts = new Map<string, any>();
const inputs = new Map<string, Hex>();
let gas = 0n;
console.log(`checking ${txs.length} transactions...`);
await inChunks(txs, 8, async (r) => {
  const [rc, tx] = await Promise.all([retry(() => pc.getTransactionReceipt({ hash: r.tx })), retry(() => pc.getTransaction({ hash: r.tx }))]);
  receipts.set(r.tx, rc);
  inputs.set(r.tx, tx.input);
  gas += rc.gasUsed;
  const to = r.kind === "fundGas" ? r.to : (target[r.kind] ?? net.hushroll);
  check(rc.status === "success", `${r.kind} ${r.tx} status ${rc.status}`);
  check(tx.from.toLowerCase() === String(r.from ?? tx.from).toLowerCase(), `${r.kind} ${r.tx} sender`);
  check(String(tx.to).toLowerCase() === String(to).toLowerCase(), `${r.kind} ${r.tx} target ${tx.to}`);
  if (to === net.hushroll) {
    const { functionName } = decodeFunctionData({ abi: hushrollAbi as any, data: tx.input });
    check(functionName === r.kind, `${r.tx} calls ${functionName}, log says ${r.kind}`);
  }
});

// 3. Each payroll run paid every listed employee in one transaction, with an encrypted amount per transfer.
const runs = log.filter((r) => r.kind === "runChecked");
for (const r of runs) {
  const rc = receipts.get(r.tx);
  const ev = (parseEventLogs({ abi: hushrollAbi as any, logs: rc.logs, eventName: "PayrollRun" }) as any[])[0]?.args;
  const tr = (parseEventLogs({ abi: [transferEvent], logs: rc.logs }) as any[]).filter((l) => l.address.toLowerCase() === net.cusdc.toLowerCase());
  check(ev && String(ev.companyId) === r.companyId && Number(ev.run) === r.run && Number(ev.employees) === r.staff, `run ${r.companyId}/${r.run} PayrollRun event`);
  check(tr.length === r.staff && tr.every((l) => l.args.amount !== pad("0x0")), `run ${r.companyId}/${r.run}: ${tr.length} encrypted transfers for ${r.staff} staff`);
  r.paid = tr.map((l) => ({ to: String(l.args.to).toLowerCase(), handle: l.args.amount as Hex }));
}

// 4. No salary, payment or payroll total appears in clear in any Hushroll call or any event of a payroll tx.
// Excluded on purpose: mint/approve/wrap (public USDC entering the confidential token) and the public
// threshold an employee chooses in requestIncomeProof.
const secrets = new Set<string>();
for (const r of log) {
  if (r.kind === "employeeChecked") r.expected.forEach((v: string) => secrets.add(v));
  if (r.kind === "runChecked") [...r.auditor.expected, ...r.employee.expected].forEach((v: string) => secrets.add(v));
}
secrets.delete("0");
const words = [...secrets].map((v) => pad(toHex(BigInt(v))).slice(2));
let scanned = 0;
for (const r of txs) {
  if (target[r.kind] || r.kind === "fundGas" || r.kind === "requestIncomeProof") continue;
  const blobs = [inputs.get(r.tx)!, ...receipts.get(r.tx).logs.flatMap((l: any) => [l.data, ...l.topics])].map((b: string) => b.toLowerCase());
  const hit = words.find((w) => blobs.some((b) => b.includes(w)));
  check(!hit, `${r.kind} ${r.tx} carries the clear amount ${hit}`);
  scanned++;
}
console.log(`scanned ${scanned} txs for ${words.length} distinct clear amounts`);

// 5. Income proofs: the on-chain answer equals the KMS public decryption and the logged expectation.
const proofs = log.filter((r) => r.kind === "proofChecked");
await inChunks(proofs, 4, async (r) => {
  const p: any = await retry(() => pc.readContract({ address: net.hushroll, abi: hushrollAbi, functionName: "incomeProof", args: [BigInt(r.proofId)] } as never));
  check(p.verifiedAt > 0n && p.meetsThreshold === r.expected && String(p.threshold) === r.threshold && p.employee.toLowerCase() === r.employee.toLowerCase() && String(p.companyId) === r.companyId, `proof #${r.proofId} on-chain state`);
  if (FAST) return;
  const res: any = await retry(() => sdkFor("verifier").decryption.decryptPublicValuesWithProof([p.encryptedResult] as never));
  const raw = res.clearValues[p.encryptedResult];
  const clear = raw === true || raw === 1n || raw === 1 || raw === "true";
  check(clear === r.expected, `proof #${r.proofId}: KMS public answer ${raw}`);
  // The KMS threshold signatures fit the real answer and not the opposite bit: the check FHE.checkSignatures makes.
  const kms = (answer: boolean) => retry(() => pc.readContract({ address: net.fhe.kmsContractAddress, abi: kmsAbi, functionName: "verifyDecryptionEIP712KMSSignatures", args: [[p.encryptedResult], encodeAbiParameters([{ type: "bool" }], [answer]), res.decryptionProof] } as never)
    .catch((e) => { if (/revert/i.test(String(e?.shortMessage ?? e))) return "reverted"; throw e; }));
  check((await kms(clear)) === true, `proof #${r.proofId}: KMS signatures accept the real answer`);
  const forged = [false, "reverted"].includes(await kms(!clear) as never);
  check(forged, `proof #${r.proofId}: KMS signatures reject the forged answer`);
  if (forged) forgedLive++;
});

if (!FAST) {
  // 6. Re-decrypt as the employees and the auditors: every transfer, each run's sum, each total, each salary.
  console.log("re-decrypting as the public test accounts...");
  const got = new Map<string, bigint>();
  const byLabel = new Map<string, Hex[]>();
  for (const r of runs) for (const t of r.paid) byLabel.set(labelOf.get(t.to)!, [...(byLabel.get(labelOf.get(t.to)!) ?? []), t.handle]);
  await inChunks([...byLabel], 4, async ([label, handles]) => {
    const vals = await decrypt(label, handles.map((handle) => ({ handle, contract: net.cusdc })));
    handles.forEach((h, i) => got.set(h, vals[i]));
  });
  for (const r of runs) {
    const vals = r.paid.map((t: any) => got.get(t.handle)!);
    const sum = vals.reduce((a: bigint, v: bigint) => a + v, 0n);
    const mine = got.get(r.paid.find((t: any) => t.to === r.employee.who.toLowerCase())?.handle);
    check(String(mine) === r.employee.expected[0], `run ${r.companyId}/${r.run}: ${r.employee.label} received ${mine}`);
    check(String(sum) === r.auditor.expected[1] && vals.some((v: bigint) => v === 0n) === r.underfunded, `run ${r.companyId}/${r.run}: transfers sum to ${sum}, underfunded ${r.underfunded}`);
  }
  for (const r of log.filter((x) => x.kind === "employeeChecked")) {
    const e: any = await retry(() => pc.readContract({ address: net.hushroll, abi: hushrollAbi, functionName: "employment", args: [BigInt(r.companyId), r.who] } as never));
    const [salary, paid] = await decrypt(r.label, [{ handle: e[1], contract: net.hushroll }, { handle: e[2], contract: net.hushroll }]);
    check(String(salary) === r.expected[0] && String(paid) === r.expected[1], `${r.label}: salary ${salary}, paid ${paid}`);
  }
  for (const r of log.filter((x) => x.kind === "companyDone")) {
    const made = log.find((x) => x.kind === "companyCreated" && x.companyId === r.companyId);
    const c: any = await retry(() => pc.readContract({ address: net.hushroll, abi: hushrollAbi, functionName: "company", args: [BigInt(r.companyId)] } as never));
    const last = runs.filter((x) => x.companyId === r.companyId).at(-1);
    const [total, lastRun] = await decrypt(made.auditorLabel, [{ handle: c[5], contract: net.hushroll }, { handle: c[6], contract: net.hushroll }]);
    check(String(total) === r.expectedTotal && String(lastRun) === last.auditor.expected[1] && Number(c[3]) === r.runs, `company ${r.companyId}: auditor total ${total}, last run ${lastRun}, runs ${c[3]}`);
  }

}

// 7. The forbidden reads are still forbidden today: the ACL does not list the reader, and the request is refused live.
// The test keys are public, so anyone can make an employee share their own value (ACL.allow); this check would show it.
console.log(FAST ? "checking the ACL for the forbidden decryptions..." : "re-trying the forbidden decryptions...");
const refusals = log.filter((x) => x.kind === "refusal");
for (const r of refusals) {
  const listed = await retry(() => pc.readContract({ address: net.fhe.aclContractAddress, abi: aclAbi, functionName: "isAllowed", args: [r.handle, r.who] } as never));
  check(listed === false, `company ${r.companyId}: the ACL now lists ${r.role} for ${r.what} (someone holding a public test key granted it with ACL.allow; see the ACL's Allowed events)`);
  if (FAST) continue;
  let refused = false;
  try {
    await sdkFor(r.role).decryption.decryptValues([{ encryptedValue: r.handle, contractAddress: r.what.includes("payment") ? net.cusdc : net.hushroll }] as never);
  } catch (e) {
    refused = /not entitled|not allowed|unauthori/i.test(String((e as Error).message));
  }
  check(refused, `company ${r.companyId}: ${r.role} reading ${r.what} is refused`);
  if (refused) refusedLive++;
}

const companies = log.filter((r) => r.kind === "companyCreated");
const moved = log.filter((r) => r.kind === "companyDone").reduce((a, r) => a + BigInt(r.expectedTotal), 0n);
console.log(`
companies ${companies.length}, payroll runs ${runs.length}, encrypted transfers ${runs.reduce((a, r) => a + r.staff, 0)},
underfunded runs ${runs.filter((r) => r.underfunded).length}, salary changes ${count("updateSalary")}, removals ${count("removeEmployee")},
income proofs ${proofs.length} (true ${proofs.filter((r) => r.expected).length}, false ${proofs.filter((r) => !r.expected).length}), forged answers rejected ${FAST ? "(not checked)" : forgedLive},
forbidden decryptions ${FAST ? `${refusals.length} (ACL only, KMS not re-tried)` : `refused ${refusedLive}/${refusals.length}`}, transactions ${txs.length}, gas ${gas}, cUSDC paid ${moved / 1_000_000n}
${fails.length ? `FAILED ${fails.length} of ${pass + fails.length} checks` : `VERIFIED: all ${pass} checks passed`}${FAST ? " (FAST: live decryptions skipped)" : ""}`);
process.exit(fails.length ? 1 : 0);
