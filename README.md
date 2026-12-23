# Hushroll: payroll where only the right people see the numbers

Hushroll pays a team in **confidential USDC** on Zama's FHE coprocessor (fhEVM).
The employer encrypts each salary in the browser, and it stays encrypted on-chain.
The chain never sees a salary, a payment or a balance in clear text.
Each role can open exactly what it needs and nothing more:

- the **employee** reads their own salary and what they were really paid;
- the **auditor** reads the company's payroll totals, never a salary;
- a **lender or landlord** checks "this person's last payroll payment was at least X". The answer is computed under FHE from the amount the token really transferred, and verified on-chain with Zama's KMS signatures. The amount itself is never revealed.

**Live demo:** https://vladimirradev.github.io/hushroll/ (Sepolia today; BSC testnet next, see [Deployments](#deployments))
**Track:** Zama, Confidential Onchain Finance, BNB Chain Privacy Hackathon
**Contract source:** verified on [Sourcify](https://repo.sourcify.dev/11155111/0x812088346F122D4f0FeAb560945Ea1678c832c3d) (exact match of creation and runtime bytecode)

### Try it in two minutes, without a wallet

Open the live demo and press **Try without a wallet**.
The page then signs inside the browser with public test accounts, and a selector in the header switches between them:

| Account | What to do | What you see |
|---|---|---|
| Alice, employee | Employee tab, **Decrypt my numbers** | Her salary at "Northwind Robotics" (company #8): 5,200 cUSDC per run, 62,400 paid over 12 runs |
| Auditor | Auditor tab, **Decrypt**, then **Decrypt salary** | Northwind's totals (152,100 paid, 12,800 in the last run), and each salary refused, because the access list on the chain does not name the auditor |
| Lender | Lender tab, **Open a sample proof** | Alice's proof #8, "last payment at least 5,000 cUSDC": true, verified on-chain |
| Demo employer | Employer tab, top to bottom | Mint test cUSDC, create a company, add Alice and Bob with one click each, run payroll, decrypt the totals |

The keys of these accounts are derived from a public string (`app/src/demo.ts`), so anyone can use them, and anyone can also spend their test ETH. If one runs dry, connect your own wallet: one wallet can play every role.
The employers of the evidence companies use private keys, so nobody can change Northwind or the other companies below.

![Employer view: three encrypted salaries, one payroll run, decrypted totals (12,500 cUSDC)](docs/img/employer.png)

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
| Audit | Auditor | Decrypts the total paid and the last-run total. If the auditor asks for a salary, the request is refused, because the access list on the chain does not name the auditor (the page shows this live). |
| Prove income | Employee | `requestIncomeProof(id, X)` computes `FHE.ge(lastPaid, X)`, where `lastPaid` is the amount the token returned as really transferred in the latest run, and marks **only that encrypted bit** as publicly decryptable. |
| Verify | Lender, anyone | Fetches the decryption and the KMS signatures from the relayer, then calls `verifyIncomeProof`, which runs `FHE.checkSignatures` on-chain. The yes/no answer is now stored on-chain and can be read by any contract. |

| Employee | Auditor | Lender |
|---|---|---|
| ![Employee view](docs/img/employee.png) | ![Auditor view with refused salaries](docs/img/auditor.png) | ![Verified income proof](docs/img/verify.png) |

## Evidence you can check yourself, with no key

`app/scripts/usage.ts` ran ten companies with 2 to 9 people each on the live Sepolia contract on 21 Dec 2026: 102 payroll runs, two raises, two people leaving, one underfunded run, 21 income proofs and 40 forbidden decryptions.
Every step is one line of [`docs/evidence/usage-sepolia.jsonl`](docs/evidence/usage-sepolia.jsonl): the transaction, the expected clear values, and what each role decrypted.
`app/scripts/verify.ts` re-checks that log against the chain and the Zama KMS. It needs no private key: it reads the chain, and it decrypts as the public test accounts (the employees, the auditor and the lender of Northwind are public accounts; the other companies' people are too, see `demoKey` in `app/src/demo.ts`).

```bash
cd app && npm ci && npm run verify   # about 6 minutes; FAST=1 skips the live decryptions
```

It checks, for every logged step:
1. the log agrees with itself (what each role decrypted is what the script expected), and each receipt succeeded, came from the logged sender and called the logged function on the logged contract;
2. each payroll run emitted `PayrollRun` and one encrypted `ConfidentialTransfer` per employee;
3. no clear salary, payment or total appears anywhere in the calldata, event data or topics of the 183 Hushroll calls that carry pay data (company, staff, payroll and proof verification; token funding and the proof threshold are public by design and not scanned);
4. each income proof is stored on-chain with the expected yes/no answer for the logged employee, company and threshold; the Zama relayer returns the same answer, and the KMS verifier contract accepts its threshold signatures for that answer and rejects them for the opposite bit (the check `FHE.checkSignatures` makes inside `verifyIncomeProof`);
5. the employees re-decrypt all 430 transfers; each run's transfers add up to the run total the auditor saw, and only the underfunded run has an unpaid person; each employee re-decrypts their salary and paid total, and each auditor the company's total paid and last run total, all equal to the log;
6. for each forbidden decryption (auditor reads a salary, colleague reads a salary, auditor reads a transfer, lender reads a total) the ACL does not list the reader, and the request is refused again, live. The Zama SDK reads that list on the chain first and stops there.

Output of the last run, 21 Dec 2026 15:49 Sofia time ([`docs/evidence/verify-sepolia.log`](docs/evidence/verify-sepolia.log)):

```
companies 10, payroll runs 102, encrypted transfers 430,
underfunded runs 1, salary changes 2, removals 2,
income proofs 21 (true 10, false 11), forged answers rejected 21,
forbidden decryptions refused 40/40, transactions 287, gas 784421289, cUSDC paid 2104512
VERIFIED: all 2046 checks passed
```

Editing the log makes the check fail: on the first company alone (52 lines), four edited values (a function name, an expected payment, a logged decryption and a proof answer) gave `FAILED 7 of 201 checks`.

## Real and simulated

| Real | Simulated |
|---|---|
| Zama's fhEVM coprocessor, ACL, KMS threshold signatures and relayer on Sepolia testnet: every encryption, decryption, refusal and proof above | The money: `cUSDCMock` is Zama's test token, and test USDC is minted for free |
| The Hushroll contract, Sourcify-verified, with no admin key | The companies and people of the usage run are scripted, with made-up names |
| Every transaction in the evidence log and in the demo | The 38 Foundry tests run on Zama's mock coprocessor (`fhevm-forge`), not on real FHE |
| Gas per payroll run, measured on-chain (below) | BSC testnet: not deployed yet, waiting for 0.003 testnet BNB |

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
- **The auditor gets totals only.** Totals get the auditor in their ACL at every run. Salaries never do. A run needs at least `MIN_EMPLOYEES = 2` people on the list, because a one-person total would be that person's pay, and the auditor can never be on the staff (`AuditorIsEmployee`), because it could subtract its own pay from a two-person total. The minimum counts listed people, not people really paid: if the employer's balance covers only one salary, or a salary is 0, that run's total is one person's pay. The change between two run totals still shows the pay of whoever joined, left or got a raise in between; those staff events are public, so this limit is stated here and not hidden. When the employer replaces the auditor, the new auditor is granted the current totals. The former auditor keeps what it was already shown, but nothing from later runs: an ACL grant cannot be revoked, so the design states this limit openly.
- **An income proof leaks one bit, and the bits are rationed.** Each proof reveals `last payment ≥ X` for one X, and every proof is public. Two limits slow down anyone who collects proofs to narrow a salary down (a binary search): each employee can make one proof per company per 24 hours (`PROOF_COOLDOWN`), and X must be a whole multiple of 100 cUSDC (`THRESHOLD_STEP`), so all proofs together pin a salary to a 100-cUSDC band at best, never to the cent. Only the employee can start a proof about themselves.
- **A proof is backed by money that moved.** The proof compares the amount the ERC-7984 transfer really moved in the latest run, not the salary the employer typed. A company that lists a friend at a high salary but never funds the run proves nothing (`test_incomeProof_countsPaymentNotTypedSalary`); a raise counts only once it is paid (`test_incomeProof_raiseWithoutPaymentDoesNotCount`); an employer cannot hire itself. Someone with real money can still pay a wallet of their own, so the Lender page shows the employer, its number of pay runs and whether the person is still employed: a lender judges the employer, as with a paper payslip.
- **A forged result is rejected.** `verifyIncomeProof` accepts the clear value only if it carries valid KMS threshold signatures for that exact handle (`test_incomeProof_rejectsForgedResult`). An employee, an employer or this website cannot forge the answer.
- **Inputs are bound to the sender.** A salary ciphertext encrypted for another user or another contract fails `FHE.fromExternal` (`test_addEmployee_rejectsProofFromAnotherUser`, `test_addEmployee_rejectsProofForAnotherContract`). An empty input proof is rejected, so an employer cannot re-import a handle it may read, such as a run total, as a salary (`test_addEmployee_rejectsEmptyInputProof`).

## Security review

We ran the `solidity-auditor` skill (12 independent Opus agents, one pass) on `src/Hushroll.sol` and fixed what it found in commit `013929e`:

| Finding | Confidence | Fix |
|---|---|---|
| The income proof compared the salary the employer typed, so anyone could create a company, list a second wallet at any salary and get a verified "yes" without paying anything. | 100 | Prove `lastPaid`, the amount the token really transferred; `NotPaidYet` before the first run; the employer cannot be its own employee. |
| A run with one person made the run total equal to that person's salary, which the auditor can decrypt. | 75 | `MIN_EMPLOYEES = 2`; the remaining difference-between-runs leak is documented above. |
| Lead: an empty input proof let the employer import any handle it may read as a salary. | lead | `EmptyInputProof` in `addEmployee` and `updateSalary`. |

A second, independent Opus reviewer then read the whole branch. Its two medium findings and what we did:

| Finding | Fix |
|---|---|
| An auditor who is also on a two-person staff can subtract its own pay from the total and learn the colleague's pay. | `AuditorIsEmployee` in `addEmployee` and `setAuditor` (`test_auditor_cannotBeOnStaff`). |
| "A total is never one person" was too strong: an underfunded run or a zero salary pays one person only. | The claim is reworded above and in the contract NatSpec. |
| Low: the public proofs add up over time. | Thresholds must be multiples of 100 cUSDC (`ThresholdNotRound`). |
| Low: the app allowed a 10th employee, a payroll with one person and "add yourself" tips the contract forbids. | The app now follows `MAX_EMPLOYEES`, `MIN_EMPLOYEES` and `EmployerIsEmployee`. |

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

- `src/Hushroll.sol` is the only contract (about 330 lines). It inherits `ZamaMultiChainConfig`, so the same bytecode picks the right Zama addresses on BSC testnet (97) and Sepolia (11155111).
- `app/` is a Vite + React single page with four tabs (Employer, Employee, Auditor, Lender) and one script that drives the whole live flow from Node (`npm run e2e`).
- The payment token is Zama's own `cUSDCMock` (ERC-7984), not a custom token. Hushroll uses the standard interface, so any ERC-7984 token can be passed to the constructor.

## Deployments

| Network | Contract | Address |
|---|---|---|
| Sepolia (Zama fhEVM v0.14) | Hushroll | [`0x812088346F122D4f0FeAb560945Ea1678c832c3d`](https://sepolia.etherscan.io/address/0x812088346F122D4f0FeAb560945Ea1678c832c3d) (deploy tx [`0xb718d724…`](https://sepolia.etherscan.io/tx/0xb718d724a92865910c5ff0d64aa340a384b76a336ab012a4098ac8f4b24a245d)) |
| Sepolia | cUSDCMock (Zama) | [`0x7c5BF43B851c1dff1a4feE8dB225b87f2C223639`](https://sepolia.etherscan.io/address/0x7c5BF43B851c1dff1a4feE8dB225b87f2C223639) |
| BSC testnet | Hushroll | deploy pending: waiting for 0.003 testnet BNB (the faucet needs a mainnet balance). One command, below. cUSDCMock [`0xbD87…9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) |

Deploying to BSC testnet is one step once the deployer holds testnet BNB:

```bash
forge build && cd app && NET=bsc DEPLOYER_KEY_FILE=<key file> npm run deploy && NET=bsc EMPLOYER_KEY_FILE=<key file> DEMO_KEYS=<json with alice/bob/auditor/lender keys> npm run e2e
```

`npm run deploy` sends the creation transaction with the node's own gas estimate (`forge script` underestimates FHE gas about 7 times), publishes the source on Sourcify and points `app/src/chain.ts` at the new address. `npm run e2e` then drives the whole flow on BSC testnet.

Live evidence on Sepolia:
- Full scripted run (`docs/evidence/e2e-sepolia.json`):
  - create company [`0x4c795755…`](https://sepolia.etherscan.io/tx/0x4c795755efb23a3754fedbd2173cac77f0abd3d23144b77e0bdf9b22e2a1698c);
  - payroll for 2 staff, 4.52M gas: [`0x94dec0a4…`](https://sepolia.etherscan.io/tx/0x94dec0a43c9f768b7c3e345a96b121aee0da3b53ddc39ebf8ff785fee66846d2);
  - income proof "last payment ≥ 4,000" [`0x5b404f36…`](https://sepolia.etherscan.io/tx/0x5b404f36cd5f2b475c611486d1a47485ae6827362efc011d3b2a536c515ae273), verified on-chain in [`0x39ed1d11…`](https://sepolia.etherscan.io/tx/0x39ed1d11db263106570f17b10d266042aa235c5e9a48ed75146b22f4d1187d48);
  - the auditor decrypted the total 7,300; Alice's salary was refused, because the ACL does not name the auditor.
- **A full 9-person payroll in one transaction**: [`0xb7274d4c…`](https://sepolia.etherscan.io/tx/0xb7274d4c0267ff3e3b9ff550c747dabeda5d817eb8204c450fd398ff7559ddbc), 16,004,594 gas used (the node estimated 16.13M), under the 16,777,216 cap.

## Limits and mainnet readiness

- **2 to 9 employees per company per payroll run.** Measured on Sepolia (`app/scripts/gas-curve.ts`), `runPayroll` costs 1.06M gas plus 1.67M gas per employee. The deployed contract allows at most 9 (`MAX_EMPLOYEES = 9`). We chose 9 on 20 December, because the node estimated 17.81M gas for ten people and we took the 16,777,216-gas limit of EIP-7825 as the ceiling. That reason does not hold: on 23 December Sepolia mined payroll transactions above that limit (up to 22.6M gas for 16 people, on a test version of the contract with a higher limit). The minimum of 2 keeps a run total from being one listed person's pay. The FHE cost is 0.92M HCU and 0.24M HCU depth per employee, well under Zama's per-transaction caps of 20M and 5M. A larger company would split its payroll into batches; that change is one loop bound and an index.
- **Gas.** On Sepolia, measured over the usage run, `addEmployee` costs 0.93M to 1.02M gas (46 calls), `requestIncomeProof` 0.68M and `verifyIncomeProof` 0.38M (21 calls each). A company's first run costs more, because it creates the encrypted totals: in the usage run 2 people cost 4.51M gas the first time and 3.59M after that, and 9 people 16.14M and 13.06M.
- **For mainnet:** swap `cUSDCMock` for a production ERC-7984 token, put the employer role behind a multisig, and keep the same contract. No admin key, no upgrade proxy, no fee: there is nothing to rug.
- **Not built (on purpose):** streaming or vesting, tax withholding, multi-currency payroll.

### Honest limits

- **An income proof cannot reveal the exact salary, but proofs add up.** Each proof publishes one bit for one threshold. Thresholds are whole multiples of 100 cUSDC and each employee gets one proof per company per 24 hours, so someone who collects all of one person's proofs can narrow a salary below 12,800 cUSDC to one 100-cUSDC band after about 7 proofs, that is 7 days (a binary search over 128 bands), and never further.
- **What the public sees.** Addresses, company names, the number of staff, when each run happened, raises and departures as events (not amounts), and proof thresholds. The change between two run totals shows the pay of whoever joined, left or got a raise in between; only the auditor and the employer can decrypt totals.
- **Trust in Zama's KMS.** Decryption depends on Zama's threshold KMS and relayer on testnet. A forged answer is rejected on-chain, but if the KMS were down, nobody could decrypt until it returned.
- **The public test accounts can be drained.** Anyone can move their test ETH and cUSDC; the evidence stays valid because it is checked against payroll state in the contract, not against balances.
- **The test accounts' keys are public, so their own data can be shared.** Anyone can sign as Alice and call the ACL's `allow` to let another account decrypt Alice's salary, as any real employee can do with their own key; no contract can stop an owner from sharing. `npm run verify` reads the ACL for every forbidden decryption and would report such a grant.
- **A proof is a snapshot.** It has no expiry; the Lender page shows whether the person is still employed and how often the employer has paid.
- **One network so far.** The same bytecode is ready for BSC testnet; it is not deployed because the faucet needs a mainnet balance.

## Run it

Contracts (Foundry 1.5+):
```bash
forge soldeer install
forge test            # 38 tests, Zama's fhevm-forge mock coprocessor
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

The ten-company usage run and its check:
```bash
cd app
NET=sepolia EMPLOYER_KEYS=<json array of 3 funded keys> npm run usage   # appends to docs/evidence/usage-sepolia.jsonl
NET=sepolia npm run verify                                              # no key needed
```

## Judges' guide

| Criterion | Where to look |
|---|---|
| Use case | Payroll is a real, recurring and privacy-critical flow. Income proofs serve lenders and landlords, who need an answer, not the number. |
| Confidentiality design | The ACL table above; `_setSalary`, `_grantTotals` and `requestIncomeProof` in `src/Hushroll.sol`. |
| Functionality | The live demo without a wallet; ten companies and 102 payroll runs in `docs/evidence/usage-sepolia.jsonl`, re-checked by `npm run verify` with no key; 38 Foundry tests. |
| UX | "Try without a wallet" with five public roles; four role tabs; every encrypted value shows as ●●●●● until its owner decrypts it; refusals are shown, not hidden; a proof is shared as one link. |
| Mainnet readiness | Measured gas and HCU limits, a standard ERC-7984 token, no admin powers. |

## Licence

MIT, see [LICENSE](LICENSE).
