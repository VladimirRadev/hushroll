// Shared plumbing for every role view: network, tx sending with an activity log, pinned reads, decryption.
import { createContext, useContext, useState, type ReactNode } from "react";
import { useChainId, useConfig, useConnection } from "wagmi";
import { readContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useZamaSDK } from "@zama-fhe/react-sdk";
import { formatUnits, parseEventLogs, parseUnits, type Hex } from "viem";
import { NETS, USDC_DECIMALS, hushrollAbi, type Net } from "./chain.ts";

export type Entry = { id: number; text: string; hash?: Hex; state: "pending" | "ok" | "error"; net: Net };
const LogCtx = createContext<{ entries: Entry[]; push: (e: Omit<Entry, "id">) => number; patch: (id: number, p: Partial<Entry>) => void } | null>(null);

export function LogProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  let next = 0;
  const push = (e: Omit<Entry, "id">) => {
    const id = Date.now() + next++;
    setEntries((xs) => [{ ...e, id }, ...xs].slice(0, 40));
    return id;
  };
  const patch = (id: number, p: Partial<Entry>) => setEntries((xs) => xs.map((x) => (x.id === id ? { ...x, ...p } : x)));
  return <LogCtx.Provider value={{ entries, push, patch }}>{children}</LogCtx.Provider>;
}
export const useLog = () => useContext(LogCtx)!;

const ZERO = "0x0000000000000000000000000000000000000000000000000000000000000000";
export const isZeroHandle = (h: string) => h === ZERO;
export const toUnits = (s: string) => parseUnits(s.replace(/[, _]/g, ""), USDC_DECIMALS);
export const fmt = (v: bigint) => Number(formatUnits(v, USDC_DECIMALS)).toLocaleString("en-US", { maximumFractionDigits: 2 });
export const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The relayer reads the ACL from its own node, which can lag the block we just mined, so even
// "not entitled" can be a false negative for a few seconds (seen live on Sepolia): retry briefly.
async function retry<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      if (/rejected|denied/i.test(msg) || i === (/not entitled|not allowed/i.test(msg) ? 4 : 10)) throw e;
      await sleep(5000);
    }
  }
}

export function useKit() {
  const config = useConfig();
  const chainId = useChainId();
  const { address, isConnected, chainId: walletChain } = useConnection();
  const sdk = useZamaSDK();
  const log = useLog();
  const net = Object.values(NETS).find((n) => n.viem.id === chainId) ?? NETS.sepolia;
  const deployed = !/^0x0+$/.test(net.hushroll);
  const onChain = isConnected && walletChain === net.viem.id;
  // Reads right after our own tx are pinned to its block: public RPCs are load-balanced and can lag.
  let pin: bigint | undefined;

  async function send(text: string, req: { address: Hex; abi: unknown; functionName: string; args: unknown[] }) {
    const id = log.push({ text, state: "pending", net });
    try {
      const hash = await writeContract(config, { ...req, chainId: net.viem.id } as never);
      log.patch(id, { hash });
      const r = await waitForTransactionReceipt(config, { hash, chainId: net.viem.id });
      if (r.status !== "success") throw new Error("transaction reverted");
      pin = r.blockNumber;
      log.patch(id, { state: "ok" });
      return r;
    } catch (e) {
      log.patch(id, { state: "error", text: `${text}: ${errText(e)}` });
      throw e;
    }
  }

  const call = (functionName: string, args: unknown[], blockNumber = pin) =>
    retry(() =>
      readContract(config, { address: net.hushroll, abi: hushrollAbi, functionName, args, blockNumber, chainId: net.viem.id } as never),
    ) as Promise<any>;

  const sendHushroll = (text: string, functionName: string, args: unknown[]) =>
    send(text, { address: net.hushroll, abi: hushrollAbi, functionName, args });

  async function encrypt(amount: bigint) {
    const r: any = await sdk.encrypt({
      values: [{ value: amount, type: "euint64" }],
      contractAddress: net.hushroll,
      userAddress: address!,
    } as never);
    return { handle: r.encryptedValues[0] as Hex, proof: r.inputProof as Hex };
  }

  // User decryption: the SDK asks the wallet for one EIP-712 permit, then the KMS re-encrypts for this browser only.
  async function decrypt(items: { handle: Hex; contract?: Hex }[]): Promise<bigint[]> {
    const todo = items.filter((x) => !isZeroHandle(x.handle));
    const out: any = todo.length
      ? await retry(() =>
          sdk.decryption.decryptValues(
            todo.map((x) => ({ encryptedValue: x.handle, contractAddress: x.contract ?? net.hushroll })) as never,
          ),
        )
      : {};
    return items.map((x) => (isZeroHandle(x.handle) ? 0n : BigInt(out[x.handle])));
  }

  const decryptPublic = (handle: Hex) =>
    retry(() => sdk.decryption.decryptPublicValuesWithProof([handle] as never)) as Promise<any>;

  const eventArg = (r: { logs: any[] }, eventName: string, arg: string) =>
    (parseEventLogs({ abi: hushrollAbi as any, logs: r.logs, eventName }) as any[])[0].args[arg] as bigint;

  return { net, deployed, address, isConnected, onChain, send, sendHushroll, call, encrypt, decrypt, decryptPublic, eventArg };
}

export function errText(e: unknown): string {
  const any = e as any;
  const m = any?.shortMessage ?? any?.cause?.shortMessage ?? any?.message ?? String(e);
  const name = any?.cause?.data?.errorName ?? any?.data?.errorName; // custom error, e.g. NotPaidYet
  return `${String(m).split("\n")[0]}${name ? ` (${name})` : ""}`.slice(0, 160);
}

// Remembers which company ids this browser has used, per network.
export function useSavedCompanies(net: Net) {
  const key = `hushroll:${net.key}:${net.hushroll}:companies`;
  const [ids, setIds] = useState<string[]>(() => JSON.parse(localStorage.getItem(key) ?? "[]"));
  const add = (id: string) => {
    const next = [id, ...ids.filter((x) => x !== id)].slice(0, 12);
    localStorage.setItem(key, JSON.stringify(next));
    setIds(next);
  };
  return { ids, add };
}

// One button that runs an async action, shows a spinner and the error inline.
export function Action({ label, run, disabled, kind = "primary" }: { label: string; run: () => Promise<unknown>; disabled?: boolean; kind?: "primary" | "ghost" }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  return (
    <span className="action">
      <button
        className={kind}
        disabled={disabled || busy}
        onClick={async () => {
          setBusy(true);
          setErr("");
          try {
            await run();
          } catch (e) {
            setErr(errText(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? <span className="spin" aria-label="working" /> : null}
        {label}
      </button>
      {err ? <span className="err" role="alert">{err}</span> : null}
    </span>
  );
}

export function Explorer({ net, hash, addr, children }: { net: Net; hash?: string; addr?: string; children: ReactNode }) {
  const href = hash ? `${net.explorer}/tx/${hash}` : `${net.explorer}/address/${addr}`;
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}
