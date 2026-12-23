// Scripted usage of the LIVE Hushroll deployment: 10 companies, about 100 payroll runs, raises, a removal and
// a new hire, an underfunded run, income proofs (true and false) verified on-chain, forged answers rejected,
// and forbidden decryptions, refused because the ACL does not list the reader. Every step is appended to docs/evidence/usage-<net>.jsonl
// with its tx hash, the value the script expected and the value the right role decrypted.
// Employees, auditors and lenders are the public test accounts of src/demo.ts; employers are private keys.
// usage: NET=sepolia EMPLOYER_KEYS=<json file: ["0x..", "0x..", "0x.."]> [ONLY=1,2] node --experimental-strip-types scripts/usage.ts
import { appendFileSync, readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, encodeAbiParameters, http, parseEther, parseEventLogs, parseAbiItem, type Hex } from "viem";
import { privateKeyToAccount, nonceManager } from "viem/accounts";
import { ZamaSDK, MemoryStorage } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/viem";
import { node } from "@zama-fhe/sdk/node";
import { NETS, hushrollAbi, tokenAbi } from "../src/chain.ts";
import { demoKey } from "../src/demo.ts";

const net = NETS[(process.env.NET ?? "sepolia") as "sepolia" | "bsc"];
const OUT = new URL(`../../docs/evidence/usage-${net.key}.jsonl`, import.meta.url);
const transport = http(net.rpc, { retryCount: 5, retryDelay: 2000 });
const pc = createPublicClient({ chain: net.viem, transport });
const M = 1_000_000n; // cUSDC has 6 decimals
const TIP = 10_000_000n; // 0.01 gwei: around the median Sepolia tip on 21 Dec 2026
const FEE_CAP = BigInt(process.env.FEE_CAP_WEI ?? 200_000_000); // 0.2 gwei: wait instead of paying a spike
const TX_GAS_CAP = 16_777_216n; // EIP-7825
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const transferEvent = parseAbiItem("event ConfidentialTransfer(address indexed from, address indexed to, bytes32 indexed amount)");

function rec(o: Record<string, unknown>) {
  appendFileSync(OUT, JSON.stringify({ t: new Date().toISOString(), ...o }, (_, v) => (typeof v === "bigint" ? v.toString() : v)) + "\n");
}

async function retry<T>(label: string, fn: () => Promise<T>, tries = 10, wait = 6000): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      console.log(`  ${label}: retry ${i} (${String((e as Error).message ?? e).split("\n")[0].slice(0, 100)})`);
      await sleep(wait);
    }
  }
}

type Role = ReturnType<typeof makeRole>;
function makeRole(key: Hex, label: string) {
  const account = privateKeyToAccount(key, { nonceManager });
  const wallet = createWalletClient({ account, chain: net.viem, transport });
  let sdk: ZamaSDK | undefined;
  const fhe = () =>
    (sdk ??= new ZamaSDK(
      createConfig({ chains: [net.fhe], publicClient: pc, walletClient: wallet, storage: new MemoryStorage(), relayers: { [net.fhe.id]: node() } } as never),
    ));
  return { label, account, wallet, addr: account.address, fhe };
}
const roles = new Map<string, Role>();
const pub = (label: string) => roles.get(label) ?? roles.set(label, makeRole(demoKey(label), label)).get(label)!;

// One lane = one employer and its own nonce sequence; lanes run in parallel.
class Lane {
  lastBlock = 0n;
  bal = 0n; // the employer's cUSDC balance, simulated exactly like ERC-7984 (a short transfer moves 0)
  n: number;
  employer: Role;
  lender: Role;
  constructor(n: number, employer: Role, lender: Role) {
    this.n = n;
    this.employer = employer;
    this.lender = lender;
  }

  read(functionName: string, args: unknown[], address: Hex = net.hushroll, abi: any = hushrollAbi) {
    return retry(`read ${functionName}`, () => pc.readContract({ address, abi, functionName, args, blockNumber: this.lastBlock || undefined } as never)) as Promise<any>;
  }

  async send(who: Role, kind: string, req: { address?: Hex; abi?: any; functionName: string; args: unknown[] }, meta: Record<string, unknown> = {}) {
    const call = { address: req.address ?? net.hushroll, abi: req.abi ?? hushrollAbi, functionName: req.functionName, args: req.args };
    const maxFeePerGas = await this.fee();
    // Estimate at the lane's last mined block: a lagging load-balanced node would under-estimate runPayroll.
    const est = await retry(`estimate ${kind}`, () =>
      pc.estimateContractGas({ ...call, account: who.account, blockNumber: this.lastBlock || undefined } as never),
    );
    const gas = (est * 105n) / 100n > TX_GAS_CAP ? TX_GAS_CAP : (est * 105n) / 100n;
    const hash = await retry(`send ${kind}`, async () => {
      try {
        return await who.wallet.writeContract({ ...call, account: who.account, chain: net.viem, gas, maxFeePerGas, maxPriorityFeePerGas: TIP } as never);
      } catch (e) {
        who.account.nonceManager?.reset({ address: who.addr, chainId: net.viem.id }); // re-read the nonce from the chain
        throw e;
      }
    }, 4, 5000);
    const r = await retry(`receipt ${kind}`, () => pc.waitForTransactionReceipt({ hash, timeout: 180_000 }), 5, 5000);
    if (r.status !== "success") {
      rec({ lane: this.n, kind, tx: hash, ok: false, error: "reverted", ...meta });
      throw new Error(`${kind} reverted: ${hash}`);
    }
    if (r.blockNumber > this.lastBlock) this.lastBlock = r.blockNumber;
    rec({ lane: this.n, kind, from: who.addr, tx: hash, block: r.blockNumber, gasUsed: r.gasUsed, ok: true, ...meta });
    console.log(`L${this.n} ${kind} ${hash} gas=${r.gasUsed}`);
    return r;
  }

  async fee() {
    for (;;) {
      const base = (await retry("block", () => pc.getBlock())).baseFeePerGas!;
      if (base * 2n + TIP <= FEE_CAP) return base * 2n + TIP;
      console.log(`  base fee ${base} wei is above the cap: waiting 60 s`);
      await sleep(60_000);
    }
  }

  async fundEth(to: Role, min: bigint) {
    const have = await retry("balance", () => pc.getBalance({ address: to.addr }));
    if (have >= min / 2n) return; // top up only when half is spent
    const e = this.employer;
    const maxFeePerGas = await this.fee();
    const hash = await retry("send eth", async () => {
      try {
        return await e.wallet.sendTransaction({ account: e.account, chain: net.viem, to: to.addr, value: min - have, maxFeePerGas, maxPriorityFeePerGas: TIP } as never);
      } catch (err) {
        e.account.nonceManager?.reset({ address: e.addr, chainId: net.viem.id });
        throw err;
      }
    }, 4, 5000);
    const r = await retry("receipt eth", () => pc.waitForTransactionReceipt({ hash, timeout: 180_000 }), 5, 5000);
    if (r.blockNumber > this.lastBlock) this.lastBlock = r.blockNumber;
    rec({ lane: this.n, kind: "fundGas", to: to.addr, value: min - have, tx: hash, block: r.blockNumber, ok: r.status === "success" });
  }

  // Mint public test USDC and wrap it into the official confidential cUSDCMock.
  async wrap(amount: bigint) {
    const e = this.employer;
    for (let left = amount; left > 0n; ) {
      const part = left > 1_000_000n * M ? 1_000_000n * M : left; // the mock mints at most 1M per call
      await this.send(e, "mintUSDC", { address: net.usdc, abi: tokenAbi, functionName: "mint", args: [e.addr, part] }, { amount: part });
      await this.send(e, "approveWrap", { address: net.usdc, abi: tokenAbi, functionName: "approve", args: [net.cusdc, part] });
      await this.send(e, "wrap", { address: net.cusdc, abi: tokenAbi, functionName: "wrap", args: [e.addr, part] }, { amount: part });
      this.bal += part;
      left -= part;
    }
  }

  async decrypt(who: Role, items: { handle: Hex; contract?: Hex }[]) {
    const out: any = await retry(`decrypt as ${who.label}`, () =>
      who.fhe().decryption.decryptValues(items.map((x) => ({ encryptedValue: x.handle, contractAddress: x.contract ?? net.hushroll })) as never),
    );
    return items.map((x) => BigInt(out[x.handle]));
  }

  // A forbidden decryption must be refused (the SDK reads the ACL first); anything else (a decrypted value) is a leak.
  async refusal(who: Role, what: string, handle: Hex, contract: Hex = net.hushroll, meta: Record<string, unknown> = {}) {
    let refused = false;
    let msg = "";
    for (let i = 0; i < 5 && !refused && !msg.startsWith("DECRYPTED"); i++) {
      if (i) await sleep(6000); // a network error is not a refusal: ask again
      try {
        const out: any = await who.fhe().decryption.decryptValues([{ encryptedValue: handle, contractAddress: contract }] as never);
        msg = `DECRYPTED ${String(out[handle])}`;
      } catch (e) {
        msg = String((e as Error).message ?? e).split("\n")[0].slice(0, 160);
        refused = /not entitled|not allowed|unauthori/i.test(msg);
      }
    }
    rec({ lane: this.n, kind: "refusal", who: who.addr, role: who.label, what, handle, refused, msg, ok: refused, ...meta });
    console.log(`L${this.n} refusal ${who.label} -> ${what}: ${refused ? "refused" : "NOT REFUSED " + msg}`);
    return refused;
  }
}

type Emp = { role: Role; salary: bigint; paid: bigint; lastPaid: bigint; active: boolean };
type Plan = {
  name: string;
  lane: number;
  staff: number;
  runs: number;
  people?: string[]; // public account labels for the staff (default: <slug>-<i>)
  auditor?: string;
  raise?: { run: number; who: number; to: bigint };
  churn?: number; // before this run: the last listed employee leaves and a new one joins
  starve?: number; // this run is underfunded on purpose: only the first listed employee can be paid
};

// Monthly salaries in cUSDC; deterministic so a re-run produces the same story.
const SALARIES = [5200, 4200, 3100, 6400, 2850, 7300, 3950, 4875.5, 5600, 3300, 8100, 2990, 4400, 6150, 3725];
const sal = (k: number) => BigInt(Math.round(SALARIES[k % SALARIES.length] * 100)) * 10_000n;

const PLANS: Plan[] = [
  { name: "Northwind Robotics", lane: 0, staff: 3, runs: 12, people: ["alice", "bob", "carol"], auditor: "auditor", raise: { run: 6, who: 1, to: 4500n * M } },
  { name: "Harbor Dental Group", lane: 0, staff: 5, runs: 10, churn: 5 },
  { name: "Kestrel Logistics", lane: 0, staff: 9, runs: 8 },
  { name: "Pine & Copper Bakery", lane: 0, staff: 2, runs: 12 },
  { name: "Thin Margin Studio", lane: 1, staff: 3, runs: 6, starve: 3 },
  { name: "Atlas Freight", lane: 1, staff: 4, runs: 10, raise: { run: 4, who: 0, to: 5900n * M } },
  { name: "Blue Fern Clinic", lane: 1, staff: 6, runs: 10 },
  { name: "Quarry Labs", lane: 2, staff: 3, runs: 12 },
  { name: "Orbit Coffee Roasters", lane: 2, staff: 7, runs: 10, churn: 6 },
  { name: "Meridian Legal", lane: 2, staff: 2, runs: 12 },
];
const slug = (s: string) => s.toLowerCase().replace(/[^a-z]+/g, "-").replace(/-$/, "");

async function company(lane: Lane, plan: Plan, idx: number) {
  const e = lane.employer;
  const s = slug(plan.name);
  const auditor = pub(plan.auditor ?? `${s}-auditor`);
  const created = await lane.send(e, "createCompany", { functionName: "createCompany", args: [plan.name, auditor.addr] }, { company: plan.name });
  const id = (parseEventLogs({ abi: hushrollAbi as any, logs: created.logs, eventName: "CompanyCreated" }) as any[])[0].args.companyId as bigint;
  rec({ lane: lane.n, kind: "companyCreated", companyId: id, name: plan.name, employer: e.addr, auditor: auditor.addr, auditorLabel: auditor.label, ok: true });
  const emps = new Map<string, Emp>();
  let hired = 0;
  const hire = async () => {
    const label = plan.people?.[hired] ?? `${s}-${hired}`;
    const role = pub(label);
    const salary = sal(idx * 3 + hired);
    hired++;
    const { encryptedValues, inputProof } = await retry("encrypt", () =>
      e.fhe().encrypt({ values: [{ value: salary, type: "euint64" }], contractAddress: net.hushroll, userAddress: e.addr } as never),
    ) as any;
    await lane.send(e, "addEmployee", { functionName: "addEmployee", args: [id, role.addr, encryptedValues[0], inputProof] }, { companyId: id, employee: role.addr, employeeLabel: label });
    emps.set(role.addr.toLowerCase(), { role, salary, paid: 0n, lastPaid: 0n, active: true });
  };
  for (let i = 0; i < plan.staff; i++) await hire();

  let total = 0n;
  let lastTransfers = new Map<string, Hex>();
  for (let run = 1; run <= plan.runs; run++) {
    if (plan.raise?.run === run) {
      const emp = [...emps.values()][plan.raise.who];
      const { encryptedValues, inputProof } = await retry("encrypt", () =>
        e.fhe().encrypt({ values: [{ value: plan.raise!.to, type: "euint64" }], contractAddress: net.hushroll, userAddress: e.addr } as never),
      ) as any;
      await lane.send(e, "updateSalary", { functionName: "updateSalary", args: [id, emp.role.addr, encryptedValues[0], inputProof] }, { companyId: id, employee: emp.role.addr });
      emp.salary = plan.raise.to;
    }
    if (plan.churn === run) {
      const order = (await lane.read("employees", [id])) as Hex[];
      const leaver = emps.get(order[order.length - 1].toLowerCase())!;
      await lane.send(e, "removeEmployee", { functionName: "removeEmployee", args: [id, leaver.role.addr] }, { companyId: id, employee: leaver.role.addr });
      leaver.active = false;
      await hire();
    }
    const order = ((await lane.read("employees", [id])) as Hex[]).map((a) => emps.get(a.toLowerCase())!);
    const cost = order.reduce((a, x) => a + x.salary, 0n);
    if (plan.starve === run) {
      const target = order[0].salary + M; // enough for the first listed employee only
      if (lane.bal < target) await lane.wrap(target - lane.bal);
    } else if (lane.bal < cost) {
      await lane.wrap(plan.starve ? cost - lane.bal : cost * BigInt(plan.runs - run + 1) - lane.bal);
    }
    // ERC-7984 pays in list order and moves 0 when the balance is short.
    let runTotal = 0n;
    for (const x of order) {
      const sent = lane.bal >= x.salary ? x.salary : 0n;
      lane.bal -= sent;
      x.lastPaid = sent;
      x.paid += sent;
      runTotal += sent;
    }
    total += runTotal;
    const r = await lane.send(e, "runPayroll", { functionName: "runPayroll", args: [id] }, { companyId: id, run, staff: order.length, expectedRunTotal: runTotal });
    const ev = (parseEventLogs({ abi: hushrollAbi as any, logs: r.logs, eventName: "PayrollRun" }) as any[])[0].args;
    const transfers = (parseEventLogs({ abi: [transferEvent], logs: r.logs }) as any[]).filter((l) => l.address.toLowerCase() === net.cusdc.toLowerCase());
    lastTransfers = new Map(transfers.map((l) => [String(l.args.to).toLowerCase(), l.args.amount as Hex]));
    const [, , , , , totalPaid, lastRunTotal] = await lane.read("company", [id]);
    const [dTotal, dRun] = await lane.decrypt(auditor, [{ handle: totalPaid }, { handle: lastRunTotal }]);
    const who = order[run % order.length];
    const [, , paidHandle] = await lane.read("employment", [id, who.role.addr]);
    const [dSent, dPaid] = await lane.decrypt(who.role, [{ handle: lastTransfers.get(who.role.addr.toLowerCase())!, contract: net.cusdc }, { handle: paidHandle }]);
    const ok = Number(ev.run) === run && Number(ev.employees) === order.length && transfers.length === order.length && dTotal === total && dRun === runTotal && dSent === who.lastPaid && dPaid === who.paid;
    rec({
      lane: lane.n, kind: "runChecked", companyId: id, run, tx: r.transactionHash, staff: order.length, transfers: transfers.length,
      auditor: { expected: [total, runTotal], decrypted: [dTotal, dRun] },
      employee: { who: who.role.addr, label: who.role.label, expected: [who.lastPaid, who.paid], decrypted: [dSent, dPaid] },
      underfunded: runTotal < cost, ok,
    });
    if (!ok) console.log(`L${lane.n} MISMATCH company ${id} run ${run}`);
    if (plan.starve === run) {
      // A listed but unpaid employee asks "was my last payment >= 100?": the honest answer is no.
      await proof(lane, id, order[1], 100n * M);
    }
  }

  // Income proofs: one true ("at least <last payment rounded down to 1,000>"), one false (just above the last payment).
  const order = ((await lane.read("employees", [id])) as Hex[]).map((a) => emps.get(a.toLowerCase())!);
  const usedForStarve = plan.starve ? order[1] : undefined;
  const pick = order.filter((x) => x !== usedForStarve);
  await proof(lane, id, pick[0], (pick[0].lastPaid / (1000n * M)) * 1000n * M);
  await proof(lane, id, pick[1], (pick[1].lastPaid / (100n * M) + 1n) * 100n * M);

  // Forbidden decryptions: each must be refused.
  const [, , , , , , lastRunTotal] = await lane.read("company", [id]);
  const [, salary0] = await lane.read("employment", [id, order[0].role.addr]);
  await lane.refusal(auditor, "an employee's salary", salary0, net.hushroll, { companyId: id });
  await lane.refusal(order[1].role, "a colleague's salary", salary0, net.hushroll, { companyId: id });
  await lane.refusal(auditor, "an employee's last payment", lastTransfers.get(order[0].role.addr.toLowerCase())!, net.cusdc, { companyId: id });
  await lane.refusal(lane.lender, "the company's payroll total", lastRunTotal, net.hushroll, { companyId: id });

  // Every employee, current or former, reads their own salary and what they were paid.
  for (const x of emps.values()) {
    const [, sh, ph] = await lane.read("employment", [id, x.role.addr]);
    const [ds, dp] = await lane.decrypt(x.role, [{ handle: sh }, { handle: ph }]);
    rec({ lane: lane.n, kind: "employeeChecked", companyId: id, who: x.role.addr, label: x.role.label, active: x.active, expected: [x.salary, x.paid], decrypted: [ds, dp], ok: ds === x.salary && dp === x.paid });
  }
  rec({ lane: lane.n, kind: "companyDone", companyId: id, name: plan.name, runs: plan.runs, expectedTotal: total, ok: true });
}

async function proof(lane: Lane, id: bigint, emp: Emp, threshold: bigint) {
  await lane.fundEth(emp.role, parseEther("0.0001"));
  const r = await lane.send(emp.role, "requestIncomeProof", { functionName: "requestIncomeProof", args: [id, threshold] }, { companyId: id, threshold });
  const ev = (parseEventLogs({ abi: hushrollAbi as any, logs: r.logs, eventName: "IncomeProofRequested" }) as any[])[0].args;
  const proofId = ev.proofId as bigint;
  const handle = ev.handle as Hex;
  const res: any = await retry("public decrypt", () => lane.lender.fhe().decryption.decryptPublicValuesWithProof([handle] as never));
  const raw = res.clearValues[handle];
  const clear = raw === true || raw === 1n || raw === 1 || raw === "true";
  // A forged answer (the opposite bit with the real KMS signatures) must be rejected on-chain.
  let forgedRejected = false;
  let forgedError = "";
  try {
    await pc.simulateContract({ address: net.hushroll, abi: hushrollAbi, functionName: "verifyIncomeProof", args: [proofId, encodeAbiParameters([{ type: "bool" }], [!clear]), res.decryptionProof], account: lane.lender.account, blockNumber: lane.lastBlock } as never);
  } catch (e) {
    forgedRejected = /revert/i.test(String((e as any)?.shortMessage ?? e)); // a network error is not a rejection
    forgedError = String((e as any)?.shortMessage ?? (e as Error).message).split("\n")[0].slice(0, 120);
  }
  await lane.fundEth(lane.lender, parseEther("0.0005"));
  const v = await lane.send(lane.lender, "verifyIncomeProof", { functionName: "verifyIncomeProof", args: [proofId, res.abiEncodedClearValues, res.decryptionProof] }, { companyId: id, proofId });
  const p = await lane.read("incomeProof", [proofId]);
  const expected = emp.lastPaid >= threshold;
  rec({
    lane: lane.n, kind: "proofChecked", companyId: id, proofId, employee: emp.role.addr, threshold, requestTx: r.transactionHash, verifyTx: v.transactionHash, handle,
    expected, relayerAnswer: clear, onChain: p.meetsThreshold, verifiedAt: p.verifiedAt, forgedRejected, forgedError,
    ok: clear === expected && p.meetsThreshold === expected && p.verifiedAt > 0n && forgedRejected,
  });
  console.log(`L${lane.n} proof #${proofId} last payment >= ${threshold / M}: ${p.meetsThreshold} (expected ${expected}), forged rejected ${forgedRejected}`);
}

const keys = JSON.parse(readFileSync(process.env.EMPLOYER_KEYS!, "utf8")) as Hex[];
const only = process.env.ONLY ? process.env.ONLY.split(",").map(Number) : null;
const lanes = keys.map((k, n) => new Lane(n, makeRole(k, `employer-${n}`), pub(`lender-${n}`)));
rec({ kind: "start", net: net.key, hushroll: net.hushroll, token: net.cusdc, employers: lanes.map((l) => l.employer.addr), ok: true });

await Promise.all(
  lanes.map(async (lane) => {
    const e = lane.employer;
    const h = (await lane.read("confidentialBalanceOf", [e.addr], net.cusdc, tokenAbi)) as Hex;
    lane.bal = /^0x0+$/.test(h) ? 0n : (await lane.decrypt(e, [{ handle: h, contract: net.cusdc }]))[0];
    rec({ lane: lane.n, kind: "employerBalance", employer: e.addr, balance: lane.bal, ok: true });
    const until = Math.floor(Date.now() / 1000) + 60 * 86_400; // covers judging (ends 22 Jan 2027)
    await lane.send(e, "setOperator", { address: net.cusdc, abi: tokenAbi, functionName: "setOperator", args: [net.hushroll, until] }, { until });
    for (const [i, plan] of PLANS.entries()) {
      if (plan.lane !== lane.n || (only && !only.includes(i + 1))) continue;
      try {
        await company(lane, plan, i);
      } catch (err) {
        rec({ lane: lane.n, kind: "companyFailed", name: plan.name, error: String((err as Error).message ?? err).slice(0, 300), ok: false });
        console.log(`L${lane.n} ${plan.name} FAILED: ${(err as Error).message}`);
      }
    }
  }),
);
rec({ kind: "end", ok: true });
process.exit(0);
