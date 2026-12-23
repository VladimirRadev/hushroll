import { useState } from "react";
import type { Hex } from "viem";
import { Action, errText, fmt, short, useKit, useSavedCompanies } from "../kit.tsx";
import { DEMO_COMPANY, isDemo } from "../demo.ts";
import { CompanyPicker, ConnectFirst, Secret, useCompany } from "./shared.tsx";

export function Auditor() {
  const kit = useKit();
  const saved = useSavedCompanies(kit.net);
  const [picked, setCompanyId] = useState<string | null>(null);
  // until the visitor picks one: public test accounts open Northwind, everyone else their last saved company
  const companyId = picked ?? (isDemo(kit.address) ? (DEMO_COMPANY[kit.net.key] ?? "") : (saved.ids[0] ?? ""));
  if (!kit.onChain) return <ConnectFirst />;
  return (
    <>
      <CompanyPicker value={companyId} onChange={setCompanyId} saved={saved.ids} />
      {companyId ? <Audit key={companyId} id={BigInt(companyId)} /> : <p className="muted">Enter the id of the company you audit.</p>}
    </>
  );
}

function Audit({ id }: { id: bigint }) {
  const kit = useKit();
  const { company, staff, error } = useCompany(id);
  const [totals, setTotals] = useState<string | null>(null);
  const [probe, setProbe] = useState<Record<string, string>>({});
  if (error) return <div className="card notice">{error}</div>;
  if (!company) return <div className="card muted">Loading…</div>;
  const isAuditor = company.auditor.toLowerCase() === kit.address?.toLowerCase();
  const isEmployer = company.employer.toLowerCase() === kit.address?.toLowerCase();

  return (
    <>
      <section className="card">
        <h3>
          Audit "{company.name}" <span className="pill">#{id.toString()}</span>
        </h3>
        <p className="muted">
          {isAuditor
            ? "You are this company's auditor: you can decrypt the payroll totals."
            : isEmployer
              ? "You are the employer. Totals decrypt for you too; set an auditor in the Employer tab to try this view with a second wallet."
              : `The auditor of this company is ${/^0x0+$/.test(company.auditor) ? "not set" : short(company.auditor)}. Your wallet will be refused.`}
        </p>
        <div className="grid3">
          <div className="stat">
            <span className="label">Employees</span>
            <span className="secret open">{staff.length}</span>
          </div>
          <div className="stat">
            <span className="label">Payroll runs</span>
            <span className="secret open">{company.payRuns.toString()}</span>
          </div>
          <div className="stat">
            <span className="label">Total paid / last run (cUSDC)</span>
            <Secret
              value={totals}
              disabled={!company.payRuns}
              reveal={async () => {
                const [t, l] = await kit.decrypt([{ handle: company.totalPaid }, { handle: company.lastRunTotal }]);
                setTotals(`${fmt(t)} / ${fmt(l)}`);
              }}
            />
          </div>
        </div>
      </section>

      <section className="card">
        <h3>Try to read an individual salary</h3>
        <p className="muted">
          The access list on the chain never names the auditor on a salary, so the request is refused. Press a button to see it live.
        </p>
        <ul className="staff">
          {staff.map((s) => (
            <li key={s}>
              <span>{short(s)}</span>
              <span className="grow" />
              {probe[s] ? (
                <span className={probe[s].startsWith("Refused") ? "refused" : "secret open"}>{probe[s]}</span>
              ) : (
                <Action
                  kind="ghost"
                  label="Decrypt salary"
                  run={async () => {
                    const [, salary] = await kit.call("employment", [id, s]);
                    try {
                      const [v] = await kit.decrypt([{ handle: salary as Hex }]);
                      setProbe((p) => ({ ...p, [s]: `${fmt(v)} (you are allowed: employer or the employee)` }));
                    } catch (e) {
                      const msg = errText(e);
                      setProbe((p) => ({ ...p, [s]: /not entitled/i.test(msg) ? "Refused: the access list on the chain does not name this account" : `Refused: ${msg.slice(0, 90)}` }));
                    }
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
