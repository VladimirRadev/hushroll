import { useEffect, useState } from "react";
import { injected, useChainId, useConfig, useConnect, useConnection, useDisconnect, useSwitchChain } from "wagmi";
import { readContracts } from "wagmi/actions";
import { NETS, hushrollAbi } from "./chain.ts";
import { Explorer, LogProvider, short, useKit, useLog } from "./kit.tsx";
import { Employer } from "./views/Employer.tsx";
import { Employee } from "./views/Employee.tsx";
import { Auditor } from "./views/Auditor.tsx";
import { Verify } from "./views/Verify.tsx";
import { DemoRole, TryDemo } from "./views/shared.tsx";

const TABS = [
  { key: "employer", label: "Employer", blurb: "Create a company, add encrypted salaries, pay everyone in one transaction." },
  { key: "employee", label: "Employee", blurb: "See your own salary and payments. Prove your income without revealing it." },
  { key: "auditor", label: "Auditor", blurb: "Check company payroll totals. Individual salaries stay sealed." },
  { key: "verify", label: "Lender", blurb: "Verify an income proof against Zama's KMS signatures. No wallet needed to look." },
] as const;
type Tab = (typeof TABS)[number]["key"];
const REPO = "https://github.com/VladimirRadev/hushroll";

function readHash(): { tab: Tab; arg?: string } {
  const [tab, arg] = location.hash.replace(/^#\/?/, "").split("/");
  return { tab: (TABS.some((t) => t.key === tab) ? tab : "employer") as Tab, arg: /^\d+$/.test(arg ?? "") ? arg : undefined }; // a non-numeric id would crash BigInt()
}

export function App() {
  const [route, setRoute] = useState(readHash);
  useEffect(() => {
    const on = () => setRoute(readHash());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return (
    <LogProvider>
      <Header />
      <main>
        <Hero />
        <nav className="tabs" role="tablist">
          {TABS.map((t) => (
            <a key={t.key} role="tab" aria-selected={route.tab === t.key} href={`#${t.key}`} className={route.tab === t.key ? "on" : ""}>
              {t.label}
            </a>
          ))}
        </nav>
        <p className="blurb">{TABS.find((t) => t.key === route.tab)!.blurb}</p>
        <Gate>
          {route.tab === "employer" && <Employer />}
          {route.tab === "employee" && <Employee />}
          {route.tab === "auditor" && <Auditor />}
          {route.tab === "verify" && <Verify initialId={route.arg} />}
        </Gate>
        <Activity />
        <WhoSeesWhat />
      </main>
      <Footer />
    </LogProvider>
  );
}

function Header() {
  const { address, isConnected, chainId: walletChain } = useConnection();
  const chainId = useChainId();
  const connect = useConnect();
  const { disconnect } = useDisconnect();
  const switchChain = useSwitchChain();
  return (
    <header className="top">
      <a className="brand" href="#employer">
        <span className="logo" aria-hidden>H</span> Hushroll
      </a>
      <div className="controls">
        <label className="net">
          <span className="sr">Network</span>
          <select value={chainId} onChange={(e) => switchChain.mutate({ chainId: Number(e.target.value) as never })}>
            {Object.values(NETS).map((n) => (
              <option key={n.key} value={n.viem.id}>
                {n.viem.name}
                {/^0x0+$/.test(n.hushroll) ? " (deploy pending)" : ""}
              </option>
            ))}
          </select>
        </label>
        {isConnected ? (
          <>
            <DemoRole />
            {walletChain !== chainId ? (
              <button className="warn" onClick={() => switchChain.mutate({ chainId: chainId as never })}>
                Switch wallet network
              </button>
            ) : null}
            <button className="ghost" onClick={() => disconnect()} title="Disconnect">
              {short(address)}
            </button>
          </>
        ) : (
          <>
            <TryDemo />
            <button className="ghost" onClick={() => connect.mutate({ connector: injected() })}>
              Connect wallet
            </button>
          </>
        )}
      </div>
    </header>
  );
}

function Hero() {
  return (
    <section className="hero">
      <h1>Payroll where only the right people see the numbers.</h1>
      <p>
        Hushroll pays a team in confidential USDC on Zama's FHE coprocessor. Salaries are encrypted before they leave the employer's
        browser and stay encrypted on-chain. The employee sees their own pay, the auditor sees company totals, and a lender can verify{" "}
        <em>"was paid at least X"</em> without ever learning the amount.
      </p>
      <LiveStats />
    </section>
  );
}

// Read from the contract on every page load, so the numbers cannot drift from the chain.
function LiveStats() {
  const config = useConfig();
  const { net, deployed } = useKit();
  const [s, setS] = useState<{ companies: number; runs: number; proofs: number } | null>(null);
  useEffect(() => {
    if (!deployed) return setS(null);
    const at = { address: net.hushroll, abi: hushrollAbi, chainId: net.viem.id } as const;
    (async () => {
      const [n, p] = await readContracts(config, { allowFailure: false, contracts: [{ ...at, functionName: "companyCount" }, { ...at, functionName: "proofCount" }] } as never) as unknown as [bigint, bigint];
      const cs = await readContracts(config, { allowFailure: false, contracts: Array.from({ length: Number(n) }, (_, i) => ({ ...at, functionName: "company", args: [BigInt(i + 1)] })) } as never) as unknown as any[];
      setS({ companies: Number(n), runs: cs.reduce((a, c) => a + Number(c[3]), 0), proofs: Number(p) });
    })().catch(() => setS(null));
  }, [net.key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s) return null;
  return (
    <p className="live">
      Live on {net.viem.name}: <b>{s.companies}</b> companies, <b>{s.runs}</b> payroll runs, <b>{s.proofs}</b> income proofs on{" "}
      <Explorer net={net} addr={net.hushroll}>
        {short(net.hushroll)}
      </Explorer>
      {net.key === "sepolia" ? (
        <>
          {" "}(<a href={`https://repo.sourcify.dev/${net.viem.id}/${net.hushroll}`} target="_blank" rel="noreferrer">verified source</a>,{" "}
          <a href={`${REPO}/blob/feat/hushroll-contracts/docs/evidence/usage-sepolia.jsonl`} target="_blank" rel="noreferrer">evidence log</a>)
        </>
      ) : null}
    </p>
  );
}

function Gate({ children }: { children: React.ReactNode }) {
  const { net, deployed } = useKit();
  if (!deployed)
    return (
      <div className="card notice">
        Hushroll is not deployed on {net.viem.name} yet. Switch the network to Ethereum Sepolia, which runs the same Zama protocol.
      </div>
    );
  return <>{children}</>;
}

function Activity() {
  const { entries } = useLog();
  if (!entries.length) return null;
  return (
    <section className="card activity" aria-live="polite">
      <h3>On-chain activity</h3>
      <ul>
        {entries.map((e) => (
          <li key={e.id} className={e.state}>
            <span className="dot" aria-hidden />
            <span>{e.text}</span>
            {e.hash ? (
              <Explorer net={e.net} hash={e.hash}>
                {short(e.hash)}
              </Explorer>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function WhoSeesWhat() {
  const rows: [string, string, string, string, string][] = [
    ["One employee's salary", "yes", "only their own", "no", "no"],
    ["Amount paid to one employee", "yes", "only their own", "no", "no"],
    ["Company payroll totals", "yes", "no", "yes", "no"],
    ["Token balances", "own", "own", "no", "no"],
    ['"Last payment ≥ X" for a proof the employee asked for', "public", "public", "public", "yes, verified on-chain"],
  ];
  return (
    <section className="card">
      <h3>Who can decrypt what</h3>
      <p className="muted">
        Enforced by Zama's on-chain ACL: every encrypted value lists the addresses allowed to decrypt it, and the KMS refuses everyone
        else. The public sees only addresses, the number of payroll runs and their timestamps.
      </p>
      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th>Value</th>
              <th>Employer</th>
              <th>Employee</th>
              <th>Auditor</th>
              <th>Lender</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r[0]}>
                {r.map((c, i) => (
                  <td key={i} className={i ? (c === "no" ? "no" : "yes") : ""}>
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Footer() {
  const { net } = useKit();
  return (
    <footer>
      <span>
        Contract{" "}
        <Explorer net={net} addr={net.hushroll}>
          {short(net.hushroll)}
        </Explorer>{" "}
        on {net.viem.name} · token{" "}
        <Explorer net={net} addr={net.cusdc}>
          cUSDCMock
        </Explorer>{" "}
        (Zama's official ERC-7984 test token)
      </span>
      <a href={REPO} target="_blank" rel="noreferrer">
        Source on GitHub
      </a>
    </footer>
  );
}
