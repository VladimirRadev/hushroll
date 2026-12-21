import { useEffect, useState } from "react";
import { isAddress, type Hex } from "viem";
import { tokenAbi } from "../chain.ts";
import { Action, Explorer, fmt, short, toUnits, useKit, useSavedCompanies } from "../kit.tsx";
import { CompanyPicker, ConnectFirst, DemoFill, Secret, readToken, useCompany } from "./shared.tsx";

const FUND = 10_000n * 1_000_000n;
const DAY = 86_400;

export function Employer() {
  const kit = useKit();
  const saved = useSavedCompanies(kit.net);
  const [companyId, setCompanyId] = useState(saved.ids[0] ?? "");
  if (!kit.onChain) return <ConnectFirst />;
  return (
    <>
      <Setup />
      <CreateCompany
        onCreated={(id) => {
          saved.add(id);
          setCompanyId(id);
        }}
      />
      <CompanyPicker value={companyId} onChange={setCompanyId} saved={saved.ids} />
      {companyId ? <CompanyAdmin key={companyId} id={BigInt(companyId)} remember={() => saved.add(companyId)} /> : null}
    </>
  );
}

function Setup() {
  const { net, address, send, decrypt } = useKit();
  const [operator, setOperator] = useState<boolean | null>(null);
  const [balance, setBalance] = useState<bigint | null>(null);
  const tok = (functionName: string, args: unknown[]) => ({ address: net.cusdc, abi: tokenAbi, functionName, args });

  useEffect(() => {
    let live = true;
    readToken(net, "isOperator", [address, net.hushroll]).then((v) => live && setOperator(Boolean(v)));
    return () => {
      live = false;
    };
  }, [net, address]);

  return (
    <section className="card">
      <h3>1 · Fund and authorise</h3>
      <p className="muted">
        Hushroll pays in Zama's official confidential test dollar (cUSDCMock, ERC-7984). Mint plain test USDC, wrap it into its encrypted
        form, then let Hushroll move it on payday. Hushroll never holds funds: each payroll run moves cUSDC straight from you to each
        employee.
      </p>
      <div className="row">
        <Action
          label="Get 10,000 test cUSDC"
          run={async () => {
            await send("Mint 10,000 test USDC", { address: net.usdc, abi: tokenAbi, functionName: "mint", args: [address, FUND] });
            await send("Approve the wrapper", { address: net.usdc, abi: tokenAbi, functionName: "approve", args: [net.cusdc, FUND] });
            await send("Wrap into confidential cUSDC", tok("wrap", [address, FUND]) as never);
            setBalance(null);
          }}
        />
        <Action
          label={operator ? "Hushroll authorised ✓ (renew 30 days)" : "Authorise Hushroll for 30 days"}
          kind={operator ? "ghost" : "primary"}
          run={async () => {
            await send("Authorise Hushroll as cUSDC operator", tok("setOperator", [net.hushroll, Math.floor(Date.now() / 1000) + 30 * DAY]) as never);
            setOperator(true);
          }}
        />
      </div>
      <div className="row">
        <span className="label">Your cUSDC balance</span>
        <Secret
          value={balance === null ? null : fmt(balance)}
          reveal={async () => {
            const h = (await readToken(net, "confidentialBalanceOf", [address])) as Hex;
            const [v] = await decrypt([{ handle: h, contract: net.cusdc }]);
            setBalance(v);
          }}
        />
      </div>
    </section>
  );
}

function CreateCompany({ onCreated }: { onCreated: (id: string) => void }) {
  const { sendHushroll, eventArg } = useKit();
  const [name, setName] = useState("Acme Labs");
  const [auditor, setAuditor] = useState("");
  const bad = auditor !== "" && !isAddress(auditor);
  return (
    <section className="card">
      <h3>2 · Create a company</h3>
      <div className="form">
        <label>
          Company name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} />
        </label>
        <label>
          Auditor address <span className="muted">(optional, can see totals only)</span>
          <input value={auditor} onChange={(e) => setAuditor(e.target.value.trim())} placeholder="0x…" aria-invalid={bad} />
          <DemoFill labels={["auditor"]} onPick={setAuditor} />
        </label>
        <Action
          label="Create company"
          disabled={!name || bad}
          run={async () => {
            const r = await sendHushroll(`Create company "${name}"`, "createCompany", [name, auditor || "0x0000000000000000000000000000000000000000"]);
            onCreated(eventArg(r, "CompanyCreated", "companyId").toString());
          }}
        />
      </div>
    </section>
  );
}

function CompanyAdmin({ id, remember }: { id: bigint; remember: () => void }) {
  const kit = useKit();
  const { company, staff, reload, error } = useCompany(id);
  const [who, setWho] = useState("");
  const [salary, setSalary] = useState("4200");
  const [totals, setTotals] = useState<{ total: bigint; last: bigint } | null>(null);
  const [auditor, setAuditor] = useState("");

  useEffect(() => {
    if (company && company.employer.toLowerCase() === kit.address?.toLowerCase()) remember();
  }, [company]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div className="card notice">{error}</div>;
  if (!company) return <div className="card muted">Loading company #{id.toString()}…</div>;
  const mine = company.employer.toLowerCase() === kit.address?.toLowerCase();
  if (!mine)
    return (
      <div className="card notice">
        Company #{id.toString()} "{company.name}" belongs to {short(company.employer)}. Only its employer can manage it.
      </div>
    );
  const full = staff.length >= 9; // MAX_EMPLOYEES

  return (
    <>
      <section className="card">
        <h3>
          3 · Team of "{company.name}" <span className="pill">#{id.toString()}</span>
        </h3>
        <p className="muted">
          The salary is encrypted in your browser with Zama's public FHE key, together with a zero-knowledge proof that you encrypted it.
          The chain only ever sees ciphertext. A payroll run needs 2 to 9 people: at least 2 so the auditor's total never equals one salary, at most 9 so one run fits in a single transaction.
        </p>
        <div className="form inline">
          <label>
            Employee address
            <input value={who} onChange={(e) => setWho(e.target.value.trim())} placeholder="0x…" aria-invalid={who !== "" && !isAddress(who)} />
            <DemoFill labels={["alice", "bob", "carol"]} onPick={setWho} />
          </label>
          <label>
            Salary per pay run (cUSDC)
            <input value={salary} onChange={(e) => setSalary(e.target.value)} inputMode="decimal" />
          </label>
          <Action
            label="Encrypt & add"
            disabled={!isAddress(who) || !Number(salary) || full}
            run={async () => {
              const enc = await kit.encrypt(toUnits(salary));
              await kit.sendHushroll(`Add ${short(who)} with an encrypted salary`, "addEmployee", [id, who, enc.handle, enc.proof]);
              setWho("");
              await reload();
            }}
          />
        </div>
        {staff.length ? (
          <ul className="staff">
            {staff.map((s) => (
              <StaffRow key={s} id={id} who={s as Hex} onChange={reload} />
            ))}
          </ul>
        ) : (
          <p className="muted">No employees yet. A payroll run needs at least two; the employer and the auditor cannot be on the staff.</p>
        )}
      </section>

      <section className="card">
        <h3>4 · Run payroll</h3>
        <p className="muted">
          One transaction pays every employee their encrypted salary. If your balance is short, the token moves 0 instead of reverting,
          so nobody can learn your balance from a failed run; the totals below always count what was really paid.
        </p>
        <div className="row">
          <Action
            label={`Pay ${staff.length} employee${staff.length === 1 ? "" : "s"}`}
            disabled={staff.length < 2} // MIN_EMPLOYEES
            run={async () => {
              await kit.sendHushroll(`Run payroll for ${staff.length} employees`, "runPayroll", [id]);
              setTotals(null);
              await reload();
            }}
          />
          <span className="muted">
            Runs so far: <b>{company.payRuns.toString()}</b>
            {company.lastRunAt ? ` · last ${new Date(Number(company.lastRunAt) * 1000).toLocaleString()}` : ""}
          </span>
        </div>
        <div className="row">
          <span className="label">Total paid / last run</span>
          <Secret
            value={totals ? `${fmt(totals.total)} / ${fmt(totals.last)}` : null}
            disabled={!company.payRuns}
            reveal={async () => {
              const [total, last] = await kit.decrypt([{ handle: company.totalPaid }, { handle: company.lastRunTotal }]);
              setTotals({ total, last });
            }}
          />
        </div>
      </section>

      <section className="card">
        <h3>Auditor</h3>
        <p className="muted">
          Current auditor: {/^0x0+$/.test(company.auditor) ? "none" : <Explorer net={kit.net} addr={company.auditor}>{short(company.auditor)}</Explorer>}. A new
          auditor is granted the current totals at once; a replaced auditor keeps what they were already shown, but not future runs.
        </p>
        <div className="form inline">
          <label>
            New auditor address
            <input value={auditor} onChange={(e) => setAuditor(e.target.value.trim())} placeholder="0x…" />
          </label>
          <Action
            label="Set auditor"
            disabled={!isAddress(auditor)}
            run={async () => {
              await kit.sendHushroll(`Set auditor ${short(auditor)}`, "setAuditor", [id, auditor]);
              setAuditor("");
              await reload();
            }}
          />
        </div>
      </section>
    </>
  );
}

function StaffRow({ id, who, onChange }: { id: bigint; who: Hex; onChange: () => Promise<void> }) {
  const kit = useKit();
  const [vals, setVals] = useState<{ salary: bigint; paid: bigint } | null>(null);
  const [edit, setEdit] = useState("");
  return (
    <li>
      <Explorer net={kit.net} addr={who}>
        {short(who)}
      </Explorer>
      <Secret
        value={vals ? `${fmt(vals.salary)} per run · paid ${fmt(vals.paid)}` : null}
        reveal={async () => {
          const [, salary, paid] = await kit.call("employment", [id, who]);
          const [s, p] = await kit.decrypt([{ handle: salary }, { handle: paid }]);
          setVals({ salary: s, paid: p });
        }}
      />
      <span className="grow" />
      <input className="small" value={edit} onChange={(e) => setEdit(e.target.value)} placeholder="new salary" inputMode="decimal" aria-label={`New salary for ${who}`} />
      <Action
        kind="ghost"
        label="Update"
        disabled={!Number(edit)}
        run={async () => {
          const enc = await kit.encrypt(toUnits(edit));
          await kit.sendHushroll(`Update ${short(who)}'s encrypted salary`, "updateSalary", [id, who, enc.handle, enc.proof]);
          setEdit("");
          setVals(null);
        }}
      />
      <Action
        kind="ghost"
        label="Remove"
        run={async () => {
          await kit.sendHushroll(`Remove ${short(who)}`, "removeEmployee", [id, who]);
          await onChange();
        }}
      />
    </li>
  );
}
