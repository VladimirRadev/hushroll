import { useEffect, useState } from "react";
import type { Hex } from "viem";
import { Action, Explorer, errText, fmt, short, useKit } from "../kit.tsx";
import { ConnectFirst } from "./shared.tsx";
import { DEMO_PROOF } from "../demo.ts";

type Proof = {
  employee: Hex;
  companyId: bigint;
  threshold: bigint;
  requestedAt: bigint;
  verifiedAt: bigint;
  meetsThreshold: boolean;
  encryptedResult: Hex;
};

export function Verify({ initialId }: { initialId?: string }) {
  const kit = useKit();
  const [draft, setDraft] = useState(initialId ?? "");
  const [id, setId] = useState(initialId ?? "");
  useEffect(() => {
    if (initialId) {
      setDraft(initialId);
      setId(initialId);
    }
  }, [initialId]);
  return (
    <>
      <section className="card picker">
        <label>
          Proof #
          <input value={draft} onChange={(e) => setDraft(e.target.value.replace(/\D/g, ""))} inputMode="numeric" placeholder="id" />
        </label>
        <button
          className="ghost"
          disabled={!draft}
          onClick={() => {
            setId(draft);
            history.replaceState(null, "", `#verify/${draft}`);
          }}
        >
          Look up
        </button>
      </section>
      {id ? (
        <ProofCard key={`${kit.net.key}-${id}`} id={BigInt(id)} />
      ) : (
        <p className="muted">
          Open the link the employee sent you, or type the proof id.{" "}
          {DEMO_PROOF[kit.net.key] ? <a href={`#verify/${DEMO_PROOF[kit.net.key]}`}>Open a sample proof (#{DEMO_PROOF[kit.net.key]})</a> : null}
        </p>
      )}
    </>
  );
}

function ProofCard({ id }: { id: bigint }) {
  const kit = useKit();
  const [proof, setProof] = useState<Proof | null>(null);
  const [company, setCompany] = useState<{ name: string; employer: Hex; payRuns: bigint; lastRunAt: bigint; employed: boolean } | null>(null);
  const [peek, setPeek] = useState<boolean | null>(null);
  const [error, setError] = useState("");

  const load = async () => {
    try {
      const p = (await kit.call("incomeProof", [id])) as Proof;
      if (/^0x0+$/.test(p.employee)) return setError(`There is no proof #${id}.`);
      setProof(p);
      const [employer, , name, payRuns, lastRunAt] = await kit.call("company", [p.companyId]);
      const [employed] = await kit.call("employment", [p.companyId, p.employee]);
      setCompany({ name, employer, payRuns, lastRunAt, employed });
    } catch (e) {
      setError(errText(e));
    }
  };
  useEffect(() => {
    load();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div className="card notice">{error}</div>;
  if (!proof) return <div className="card muted">Loading proof #{id.toString()}…</div>;
  const verified = proof.verifiedAt > 0n;

  return (
    <section className={`card proof ${verified ? (proof.meetsThreshold ? "pass" : "fail") : ""}`}>
      <h3>
        Income proof <span className="pill">#{id.toString()}</span>
      </h3>
      <dl>
        <dt>Employee</dt>
        <dd>
          <Explorer net={kit.net} addr={proof.employee}>
            {short(proof.employee)}
          </Explorer>
        </dd>
        <dt>Employer</dt>
        <dd>
          "{company?.name}" (company #{proof.companyId.toString()}) ·{" "}
          {company ? (
            <Explorer net={kit.net} addr={company.employer}>
              {short(company.employer)}
            </Explorer>
          ) : null}{" "}
          · {company?.payRuns.toString()} payroll run{company?.payRuns === 1n ? "" : "s"}
          {company?.lastRunAt ? `, last ${new Date(Number(company.lastRunAt) * 1000).toLocaleString()}` : ""}
        </dd>
        <dt>Employed now</dt>
        <dd>{company ? (company.employed ? "yes" : "no, removed since the proof") : "…"}</dd>
        <dt>Claim</dt>
        <dd>
          Last payroll payment was at least <b>{fmt(proof.threshold)} cUSDC</b>
        </dd>
        <dt>Asked</dt>
        <dd>{new Date(Number(proof.requestedAt) * 1000).toLocaleString()}</dd>
        <dt>Result</dt>
        <dd className="verdict">
          {verified ? (
            <>
              {proof.meetsThreshold ? "✓ TRUE" : "✗ FALSE"} <span className="muted">· verified on-chain {new Date(Number(proof.verifiedAt) * 1000).toLocaleString()}</span>
            </>
          ) : peek !== null ? (
            <>
              {peek ? "TRUE" : "FALSE"} <span className="muted">· from the Zama relayer, not yet verified on-chain</span>
            </>
          ) : (
            <span className="muted">not revealed yet</span>
          )}
        </dd>
      </dl>
      <p className="muted">
        The amount itself is never revealed: only the encrypted yes/no bit was marked publicly decryptable. The bit compares a
        payment the token really transferred, not a typed salary. Verifying checks the threshold signatures of Zama's KMS nodes
        on-chain, so nobody can forge the answer. Still judge the employer: anyone with the money can pay a wallet of their own.
      </p>
      {!verified ? (
        <div className="row">
          <Action
            kind="ghost"
            label="Read the answer (free, no wallet)"
            run={async () => {
              const r = await kit.decryptPublic(proof.encryptedResult);
              setPeek(Boolean(r.clearValues[proof.encryptedResult]));
            }}
          />
          {kit.onChain ? (
            <Action
              label="Verify on-chain"
              run={async () => {
                const r = await kit.decryptPublic(proof.encryptedResult);
                await kit.sendHushroll(`Verify income proof #${id}`, "verifyIncomeProof", [id, r.abiEncodedClearValues, r.decryptionProof]);
                await load();
              }}
            />
          ) : (
            <ConnectFirst />
          )}
        </div>
      ) : null}
    </section>
  );
}
