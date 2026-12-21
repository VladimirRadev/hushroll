import { useCallback, useEffect, useState } from "react";
import { createPublicClient, http, type Hex } from "viem";
import { injected, useConnect, useConnection, useConnectors } from "wagmi";
import { DEMO_ROLES, demoAddress, demoWallet, isDemo } from "../demo.ts";
import { tokenAbi, type Net } from "../chain.ts";
import { Action, errText, useKit } from "../kit.tsx";

const clients = new Map<string, ReturnType<typeof createPublicClient>>();
const client = (net: Net) => {
  if (!clients.has(net.key)) clients.set(net.key, createPublicClient({ chain: net.viem, transport: http(net.rpc) }));
  return clients.get(net.key)!;
};
export const readToken = (net: Net, functionName: string, args: unknown[]) =>
  client(net).readContract({ address: net.cusdc, abi: tokenAbi, functionName, args } as never);

export type Company = {
  employer: Hex;
  auditor: Hex;
  name: string;
  payRuns: bigint;
  lastRunAt: bigint;
  totalPaid: Hex;
  lastRunTotal: Hex;
};

export function useCompany(id: bigint) {
  const { call } = useKit();
  const [company, setCompany] = useState<Company | null>(null);
  const [staff, setStaff] = useState<readonly Hex[]>([]);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    try {
      const [employer, auditor, name, payRuns, lastRunAt, totalPaid, lastRunTotal] = await call("company", [id]);
      setCompany({ employer, auditor, name, payRuns, lastRunAt, totalPaid, lastRunTotal });
      setStaff(await call("employees", [id]));
      setError("");
    } catch (e) {
      setError(/UnknownCompany/.test(String((e as any)?.message ?? e)) ? `There is no company #${id}.` : errText(e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => {
    reload();
  }, [reload]);
  return { company, staff, reload, error };
}

// Connects the in-page public test account for the role that matches the open tab.
export function TryDemo() {
  const connect = useConnect();
  const connectors = useConnectors();
  return (
    <button
      className="primary"
      onClick={() => {
        const tab = location.hash.replace(/^#\/?/, "").split("/")[0] || "employer";
        demoWallet.setRole((DEMO_ROLES.find((r) => r.tab === tab) ?? DEMO_ROLES[0]).label);
        connect.mutate({ connector: connectors.find((c) => c.id === "hushroll-demo")! });
      }}
    >
      Try without a wallet
    </button>
  );
}

export function DemoRole() {
  const { address } = useConnection();
  if (!isDemo(address)) return null;
  return (
    <label className="net">
      <span className="sr">Public test account</span>
      <select
        value={demoWallet.role()}
        onChange={(e) => {
          const r = DEMO_ROLES.find((x) => x.label === e.target.value)!;
          demoWallet.setRole(r.label);
          if (!location.hash.startsWith(`#${r.tab}`)) location.hash = r.tab;
        }}
      >
        {DEMO_ROLES.map((r) => (
          <option key={r.label} value={r.label}>
            {r.name}
          </option>
        ))}
      </select>
    </label>
  );
}

// With a public test account connected: one click fills in another public account's address.
export function DemoFill({ labels, onPick }: { labels: string[]; onPick: (addr: string) => void }) {
  const { address } = useConnection();
  if (!isDemo(address)) return null;
  return (
    <span className="chips">
      {labels.map((l) => (
        <button key={l} type="button" className="chip" onClick={() => onPick(demoAddress(l))}>
          {l[0].toUpperCase() + l.slice(1)}
        </button>
      ))}
    </span>
  );
}

export function ConnectFirst() {
  const connect = useConnect();
  const { isConnected, net } = useKit();
  return (
    <div className="card notice">
      {isConnected ? (
        <>Switch your wallet to {net.viem.name} (button at the top right).</>
      ) : (
        <>
          Connect a wallet on {net.viem.name} to continue, or use a public test account that signs inside this page.{" "}
          <TryDemo />{" "}
          <button className="ghost" onClick={() => connect.mutate({ connector: injected() })}>
            Connect wallet
          </button>
        </>
      )}
    </div>
  );
}

export function CompanyPicker({ value, onChange, saved }: { value: string; onChange: (v: string) => void; saved: string[] }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <section className="card picker">
      <label>
        Company #
        <input value={draft} onChange={(e) => setDraft(e.target.value.replace(/\D/g, ""))} inputMode="numeric" placeholder="id" />
      </label>
      <button className="ghost" disabled={!draft} onClick={() => onChange(draft)}>
        Open
      </button>
      {saved.length ? (
        <span className="chips">
          {saved.map((id) => (
            <button key={id} className={id === value ? "chip on" : "chip"} onClick={() => onChange(id)}>
              #{id}
            </button>
          ))}
        </span>
      ) : null}
    </section>
  );
}

// An encrypted value: shows a sealed placeholder until the viewer decrypts it with their own wallet permit.
export function Secret({ value, reveal, disabled }: { value: bigint | string | null; reveal: () => Promise<unknown>; disabled?: boolean }) {
  if (value !== null) return <span className="secret open">{typeof value === "bigint" ? value.toString() : value}</span>;
  return (
    <span className="secret">
      <span className="sealed" aria-label="encrypted">
        ●●●●●
      </span>
      <Action kind="ghost" label="Decrypt" run={reveal} disabled={disabled} />
    </span>
  );
}
