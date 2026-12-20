# Hushroll: payroll where only the right people see the numbers

Hushroll pays a team in **confidential USDC** on Zama's FHE coprocessor (fhEVM).
The employer encrypts each salary in the browser, and it stays encrypted on-chain.
The chain never sees a salary, a payment or a balance in clear text.
Each role can open exactly what it needs and nothing more:

- the **employee** reads their own salary and what they were really paid;
- the **auditor** reads the company's payroll totals, never one person's salary;
- a **lender or landlord** checks "this person's last payroll payment was at least X". The answer is computed under FHE from the amount the token really transferred, and verified on-chain with Zama's KMS signatures. The amount itself is never revealed.

**Live demo:** https://vladimirradev.github.io/hushroll/ (Sepolia today; BSC testnet next, see [Deployments](#deployments))
**Track:** Zama, Confidential Onchain Finance, BNB Chain Privacy Hackathon

![Employer view: three encrypted salaries, one payroll run, decrypted totals](docs/img/employer.png)

## Why payroll

On a public chain, a payroll run publishes every salary to the whole world: colleagues, competitors and anyone else who looks.
That is why companies do not pay salaries on-chain today, even in stablecoins.
Hushroll keeps the single-transaction convenience of an on-chain payroll and removes the leak.
It also adds something a bank transfer cannot do: **a verifiable income proof that discloses one bit**.

## What it does (all live on testnet)

| Step | Who | What happens on-chain |
|---|---|---|
| Fund | Employer | Mint test USDC, wrap it into Zama's official confidential `cUSDCMock` (ERC-7984), then authorise Hushroll as an operator for 30 days. Hushroll never holds funds. |
| Create company | Employer | `createCompany(name, auditor)` |
| Add staff | Employer | The browser encrypts the salary with Zama's public key and attaches a zero-knowledge input proof. Then `addEmployee(id, employee, externalEuint64, proof)` runs. |
| Pay | Employer | `runPayroll(id)` moves each encrypted salary straight from the employer to each employee in **one transaction**, then updates the encrypted totals. |
| Read own pay | Employee | Signs an EIP-712 permit. The Zama KMS re-encrypts the salary, the paid total and the balance for that browser only. |
| Audit | Auditor | Decrypts the total paid and the last-run total. If the auditor asks for a salary, the KMS refuses it (the page shows this live). |
| Prove income | Employee | `requestIncomeProof(id, X)` computes `FHE.ge(lastPaid, X)`, where `lastPaid` is the amount the token returned as really transferred in the latest run, and marks **only that encrypted bit** as publicly decryptable. |
| Verify | Lender, anyone | Fetches the decryption and the KMS signatures from the relayer, then calls `verifyIncomeProof`, which runs `FHE.checkSignatures` on-chain. The yes/no answer is now stored on-chain and can be read by any contract. |

| Employee | Auditor | Lender |
|---|---|---|
| ![Employee view](docs/img/employee.png) | ![Auditor view with KMS refusals](docs/img/auditor.png) | ![Verified income proof](docs/img/verify.png) |

## Confidentiality design: who can decrypt what

Every encrypted value carries an access list (the Zama ACL contract).
The KMS decrypts a value only for an address on its list, and only after that address signs a permit.

| Value | Type | Employer | Employee | Auditor | Lender / public |
|---|---|---|---|---|---|
| One salary | `euint64` | yes | only their own | **no** | no |
| Last payment to one employee | `euint64` | yes | only their own | **no** | no |
| Paid to one employee (running) | `euint64` | yes | only their own | **no** | no |
| Company total paid / last run | `euint64` | yes | no | **yes** | no |
| Token balances (ERC-7984) | `euint64` | own | own | no | no |
| "last payment ≥ X" for a proof the employee asked for | `ebool` | public | public | public | **yes, verified on-chain** |

What stays public: addresses, the company name, the number of staff, the number and time of payroll runs, and the threshold X of an income proof (the lender chose it, so it is not secret).

Design points:
- **The real amount is counted, not the intended one.** An ERC-7984 transfer never reverts on a low balance. It moves 0 instead, so a failed payment cannot be used to probe the employer's balance. Hushroll adds the *returned* transferred amount to each employee's `paidTotal` and to the company totals. The numbers the auditor sees are therefore what really moved (`test_runPayroll_underfundedPaysZeroAndCountsTruth`).
- **The auditor gets totals only, and a total is never one person.** Totals get the auditor in their ACL at every run. Salaries never do. A run needs at least `MIN_EMPLOYEES = 2` people, because a one-person total would be that person's salary. The change between two run totals still shows the pay of whoever joined, left or got a raise in between; those staff events are public, so this limit is stated here and not hidden. When the employer replaces the auditor, the new auditor is granted the current totals. The former auditor keeps what it was already shown, but nothing from later runs: an ACL grant cannot be revoked, so the design states this limit openly.
- **An income proof leaks one bit, and the bits are rationed.** Each proof reveals `last payment ≥ X` for one X. To stop a lender from narrowing a salary down by asking many thresholds (a binary search), each employee can make one proof per company per 24 hours (`PROOF_COOLDOWN`). Only the employee can start a proof about themselves.
- **A proof is backed by money that moved.** The proof compares the amount the ERC-7984 transfer really moved in the latest run, not the salary the employer typed. A company that lists a friend at a high salary but never funds the run proves nothing (`test_incomeProof_countsPaymentNotTypedSalary`); a raise counts only once it is paid (`test_incomeProof_raiseWithoutPaymentDoesNotCount`); an employer cannot hire itself. Someone with real money can still pay a wallet of their own, so the Lender page shows the employer, its number of pay runs and whether the person is still employed: a lender judges the employer, as with a paper payslip.
- **A forged result is rejected.** `verifyIncomeProof` accepts the clear value only if it carries valid KMS threshold signatures for that exact handle (`test_incomeProof_rejectsForgedResult`). An employee, an employer or this website cannot forge the answer.
- **Inputs are bound to the sender.** A salary ciphertext encrypted for another user or another contract fails `FHE.fromExternal` (`test_addEmployee_rejectsProofFromAnotherUser`). An empty input proof is rejected, so an employer cannot re-import a handle it may read, such as a run total, as a salary (`test_addEmployee_rejectsEmptyInputProof`).

## Security review

We ran the `solidity-auditor` skill (12 independent Opus agents, one pass) on `src/Hushroll.sol` and fixed what it found in commit `013929e`:

| Finding | Confidence | Fix |
|---|---|---|
| The income proof compared the salary the employer typed, so anyone could create a company, list a second wallet at any salary and get a verified "yes" without paying anything. | 100 | Prove `lastPaid`, the amount the token really transferred; `NotPaidYet` before the first run; the employer cannot be its own employee. |
| A run with one person made the run total equal to that person's salary, which the auditor can decrypt. | 75 | `MIN_EMPLOYEES = 2`; the remaining difference-between-runs leak is documented above. |
| Lead: an empty input proof let the employer import any handle it may read as a salary. | lead | `EmptyInputProof` in `addEmployee` and `updateSalary`. |

Other leads we accept and document: a proof is a snapshot with no expiry (the Lender page shows current employment); a replaced auditor keeps totals it was already shown; encrypted totals wrap at 2^64 base units (about 18 trillion USDC).

## Architecture

```
browser (React + wagmi + @zama-fhe/react-sdk)
   │ encrypt salary + ZK input proof          │ user decrypt (EIP-712 permit)
   ▼                                          ▼
Hushroll.sol ──confidentialTransferFrom──▶ cUSDCMock (ERC-7984, Zama's official test token)
   │ FHE.add / ge / allow / makePubliclyDecryptable
   ▼
Zama fhEVM coprocessor + ACL ──▶ KMS threshold network ──▶ relayer (public + user decryption)
```

- `src/Hushroll.sol` is the only contract (about 320 lines). It inherits `ZamaMultiChainConfig`, so the same bytecode picks the right Zama addresses on BSC testnet (97) and Sepolia (11155111).
- `app/` is a Vite + React single page with four tabs (Employer, Employee, Auditor, Lender) and one script that drives the whole live flow from Node (`npm run e2e`).
- The payment token is Zama's own `cUSDCMock` (ERC-7984), not a custom token. Hushroll uses the standard interface, so any ERC-7984 token can be passed to the constructor.

## Deployments

| Network | Contract | Address |
|---|---|---|
| Sepolia (Zama fhEVM v0.14) | Hushroll | [`0x3f014d65DF6D41dcB2ac65854c2836aF7380E98C`](https://sepolia.etherscan.io/address/0x3f014d65DF6D41dcB2ac65854c2836aF7380E98C) (deploy tx [`0x1c4e6b5c…`](https://sepolia.etherscan.io/tx/0x1c4e6b5cfb33d7f6633c5e42571516c8e0ed4d8734f218b5c8c7dde5f2ff1545)) |
| Sepolia | cUSDCMock (Zama) | [`0x7c5BF43B851c1dff1a4feE8dB225b87f2C223639`](https://sepolia.etherscan.io/address/0x7c5BF43B851c1dff1a4feE8dB225b87f2C223639) |
| BSC testnet | Hushroll | deploy pending: waiting for testnet BNB (the faucet needs a mainnet balance); the same `Deploy.s.sol`, cUSDCMock [`0xbD87…9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) |

Live evidence on Sepolia:
- Full scripted run (`docs/evidence/e2e-sepolia.json`):
  - create company [`0x908fdc74…`](https://sepolia.etherscan.io/tx/0x908fdc748a7cea026c03a5d00bccd458508fdf72ec58cdde1841d14d1d7726ab);
  - payroll for 2 staff, 4.52M gas: [`0x4830fc38…`](https://sepolia.etherscan.io/tx/0x4830fc3821401f9ad43bbb341e8df4153ce80f9a48c82452fd964b7efb2ed4ae);
  - income proof "last payment ≥ 4,000" [`0xac54a05a…`](https://sepolia.etherscan.io/tx/0xac54a05a731ccdaeb71ef0a83a79c560bb88b9648f297b1250e7a1e61f2ce00a), verified on-chain in [`0x1dc26903…`](https://sepolia.etherscan.io/tx/0x1dc269036f0b345153bc68bae883d4a795f1937ecb62259bfafbe0009549f6c0);
  - the auditor decrypted the total 7,300 and the KMS refused it Alice's salary.
- **A full 9-person payroll in one transaction**: [`0x24343359…`](https://sepolia.etherscan.io/tx/0x24343359690ed59e73635220246a37abfaab49d830646348b5c178fcf663744d), 16,004,547 gas.

## Limits and mainnet readiness

- **2 to 9 employees per company per payroll run.** Measured on Sepolia (`app/scripts/gas-curve.ts`), `runPayroll` costs 1.06M gas plus 1.67M gas per employee. Ten employees cost 17.81M gas, which is above the 16,777,216-gas per-transaction cap of EIP-7825, so `MAX_EMPLOYEES = 9`. The minimum of 2 keeps a run total from being one person's salary. The FHE cost is 0.92M HCU and 0.24M HCU depth per employee, well under Zama's per-transaction caps of 20M and 5M. A larger company would split its payroll into batches; that change is one loop bound and an index.
- **Gas.** On Sepolia, `addEmployee` costs about 1.0M gas, `requestIncomeProof` 0.77M and `verifyIncomeProof` 0.38M.
- **For mainnet:** swap `cUSDCMock` for a production ERC-7984 token, put the employer role behind a multisig, and keep the same contract. No admin key, no upgrade proxy, no fee: there is nothing to rug.
- **Not built (on purpose):** streaming or vesting, tax withholding, multi-currency payroll.

## Run it

Contracts (Foundry 1.5+):
```bash
forge soldeer install
forge test            # 33 tests, Zama's fhevm-forge mock coprocessor
```

Web app:
```bash
cd app
npm ci                # .npmrc sets ignore-scripts=true
npm run dev           # http://localhost:5173, needs an injected wallet on Sepolia
```

The whole live flow from Node (Sepolia):
```bash
cd app
NET=sepolia EMPLOYER_KEY_FILE=<file with a funded key> DEMO_KEYS=<json with alice/bob/auditor/lender keys> npm run e2e
```

## Judges' guide

| Criterion | Where to look |
|---|---|
| Use case | Payroll is a real, recurring and privacy-critical flow. Income proofs serve lenders and landlords, who need an answer, not the number. |
| Confidentiality design | The ACL table above; `_setSalary`, `_grantTotals` and `requestIncomeProof` in `src/Hushroll.sol`. |
| Functionality | The live demo; `docs/evidence/e2e-sepolia.json`; 33 Foundry tests. |
| UX | Four role tabs; every encrypted value shows as ●●●●● until its owner decrypts it; refusals are shown, not hidden; a proof is shared as one link. |
| Mainnet readiness | Measured gas and HCU limits, a standard ERC-7984 token, no admin powers. |

## Licence

MIT, see [LICENSE](LICENSE).
