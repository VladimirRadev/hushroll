import { useEffect, useState } from "react";
import type { Hex } from "viem";
import { Action, fmt, toUnits, useKit, useSavedCompanies } from "../kit.tsx";
import { DEMO_COMPANY, isDemo } from "../demo.ts";
import { CompanyPicker, ConnectFirst, readToken, useCompany } from "./shared.tsx";

export function Employee() {
  const kit = useKit();
  const saved = useSavedCompanies(kit.net);
  const [picked, setCompanyId] = useState<string | null>(null);
  // until the visitor picks one: public test accounts open Northwind, everyone else their last saved company
  const companyId = picked ?? (isDemo(kit.address) ? (DEMO_COMPANY[kit.net.key] ?? "") : (saved.ids[0] ?? ""));
  if (!kit.onChain) return <ConnectFirst />;
  return (
    <>
      <CompanyPicker value={companyId} onChange={setCompanyId} saved={saved.ids} />
      {companyId ? <MyJob key={companyId} id={BigInt(companyId)} /> : <p className="muted">Enter the id of the company that pays you.</p>}
    </>
  );
}

function MyJob({ id }: { id: bigint }) {
  const kit = useKit();
  const { company, error } = useCompany(id);
  const [job, setJob] = useState<{ active: boolean; salary: Hex; paid: Hex; lastProofAt: bigint } | null>(null);
  const [mine, setMine] = useState<{ salary: bigint; paid: bigint; balance: bigint } | null>(null);
  const [threshold, setThreshold] = useState("3000");
  const [proofId, setProofId] = useState<string>("");

  const load = async () => {
    const [active, salary, paid, lastProofAt] = await kit.call("employment", [id, kit.address]);
    setJob({ active, salary, paid, lastProofAt });
  };
  useEffect(() => {
    load();
  }, [id, kit.address]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div className="card notice">{error}</div>;
  if (!company || !job) return <div className="card muted">Loading…</div>;
  if (!job.active)
    return (
      <div className="card notice">
        Your address is not on the payroll of "{company.name}". Ask the employer to add you.
      </div>
    );
  const next = Number(job.lastProofAt) + 86_400;
  const cooling = job.lastProofAt > 0n && Date.now() / 1000 < next;
  const link = proofId ? `${location.origin}${location.pathname}#verify/${proofId}` : "";

  return (
    <>
      <section className="card">
        <h3>
          Your pay at "{company.name}" <span className="pill">#{id.toString()}</span>
        </h3>
        <p className="muted">
          Only you and your employer can decrypt these numbers. Decrypting asks your wallet to sign a permit; the Zama KMS then
          re-encrypts the value for this browser session alone.
        </p>
        <div className="grid3">
          <Stat label="Salary per pay run" value={mine && fmt(mine.salary)} />
          <Stat label="Paid to you so far" value={mine && fmt(mine.paid)} />
          <Stat label="Your cUSDC balance" value={mine && fmt(mine.balance)} />
        </div>
        {!mine ? (
          <Action
            label="Decrypt my numbers"
            run={async () => {
              const bal = (await readToken(kit.net, "confidentialBalanceOf", [kit.address])) as Hex;
              const [salary, paid, balance] = await kit.decrypt([
                { handle: job.salary },
                { handle: job.paid },
                { handle: bal, contract: kit.net.cusdc },
              ]);
              setMine({ salary, paid, balance });
            }}
          />
        ) : null}
      </section>

      <section className="card">
        <h3>Prove your income, keep your salary private</h3>
        <p className="muted">
          A landlord or lender asks: "were you paid at least X?" Hushroll compares your last payment, the amount the token
          really transferred, with X inside FHE and publishes only the yes/no answer. A salary that was never paid proves nothing. Anyone can then verify that answer against the Zama KMS signatures on-chain. One proof per
          day, and only round thresholds (multiples of 100 cUSDC), so asking many thresholds narrows your pay down slowly and
          never to the cent.
        </p>
        <div className="form inline">
          <label>
            Threshold (cUSDC, a multiple of 100)
            <input value={threshold} onChange={(e) => setThreshold(e.target.value)} inputMode="decimal" />
          </label>
          <Action
            label="Create income proof"
            disabled={!Number(threshold) || Number(threshold) % 100 !== 0 || cooling}
            run={async () => {
              const r = await kit.sendHushroll(`Request proof "last payment ≥ ${threshold}"`, "requestIncomeProof", [id, toUnits(threshold)]);
              setProofId(kit.eventArg(r, "IncomeProofRequested", "proofId").toString());
              await load();
            }}
          />
        </div>
        {cooling ? <p className="muted">Next proof available {new Date(next * 1000).toLocaleString()}.</p> : null}
        {proofId ? (
          <div className="share">
            Proof <b>#{proofId}</b> created. Send this link to the lender:{" "}
            <a href={`#verify/${proofId}`}>{link}</a>
            <button className="ghost" onClick={() => navigator.clipboard.writeText(link)}>
              Copy
            </button>
          </div>
        ) : null}
      </section>
    </>
  );
}

function Stat({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="stat">
      <span className="label">{label}</span>
      {value === null ? <span className="sealed" aria-label="encrypted">●●●●●</span> : <span className="secret open">{value}</span>}
    </div>
  );
}
