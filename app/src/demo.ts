// Public test accounts. Their private keys are derived from a public string ON PURPOSE:
// a judge can use the live demo without a wallet, and anyone can re-run the evidence checks
// (scripts/verify.ts) as the employee or the auditor who was paid. Testnet only: never send real funds.
// The employers of the evidence companies are NOT public accounts, so nobody can change those companies.
import { createWalletClient, http, keccak256, stringToHex, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { NETS } from "./chain.ts";

export const demoKey = (label: string): Hex => keccak256(stringToHex(`hushroll public test account/${label}`));
export const demoAddress = (label: string) => privateKeyToAccount(demoKey(label)).address;

// The accounts behind "Try without a wallet", and the tab each one opens.
export const DEMO_ROLES = [
  { label: "employer", name: "Demo employer", tab: "employer" },
  { label: "alice", name: "Alice, employee", tab: "employee" },
  { label: "bob", name: "Bob, employee", tab: "employee" },
  { label: "auditor", name: "Auditor", tab: "auditor" },
  { label: "lender", name: "Lender", tab: "verify" },
] as const;
const demoAddrs = new Set(DEMO_ROLES.map((r) => demoAddress(r.label).toLowerCase()));
export const isDemo = (addr?: string) => !!addr && demoAddrs.has(addr.toLowerCase());

// "Northwind Robotics": paid 12 times by a private employer in the usage run (docs/evidence/usage-sepolia.jsonl).
// Alice, Bob and Carol work there and the public Auditor audits it; DEMO_PROOF is Alice's verified income proof.
export const DEMO_COMPANY: Partial<Record<keyof typeof NETS, string>> = { sepolia: "8" };
export const DEMO_PROOF: Partial<Record<keyof typeof NETS, string>> = { sepolia: "8" };

// A minimal EIP-1193 wallet that signs inside the page with the selected public test account.
type Listener = (arg: unknown) => void;
const listeners = new Map<string, Set<Listener>>();
const store = typeof window === "undefined" ? undefined : window.localStorage;
let role = store?.getItem("hushroll:demo-role") ?? "employer";
let chainId: number = NETS.sepolia.viem.id;
const account = () => privateKeyToAccount(demoKey(role));
const net = () => Object.values(NETS).find((n) => n.viem.id === chainId) ?? NETS.sepolia;
const emit = (event: string, arg: unknown) => listeners.get(event)?.forEach((f) => f(arg));

export const demoWallet = {
  role: () => role,
  setRole(label: string) {
    role = label;
    store?.setItem("hushroll:demo-role", label);
    emit("accountsChanged", [account().address]);
  },
  on(event: string, f: Listener) {
    listeners.set(event, (listeners.get(event) ?? new Set()).add(f));
  },
  removeListener(event: string, f: Listener) {
    listeners.get(event)?.delete(f);
  },
  async request({ method, params = [] }: { method: string; params?: any[] }): Promise<unknown> {
    const wallet = createWalletClient({ account: account(), chain: net().viem, transport: http(net().rpc) });
    switch (method) {
      case "eth_requestAccounts":
        store?.setItem("hushroll:demo-connected", "1");
        return [account().address];
      case "eth_accounts": // empty until the visitor clicks "Try without a wallet", so a page load never auto-connects
        return store?.getItem("hushroll:demo-connected") ? [account().address] : [];
      case "eth_chainId":
        return toHex(chainId);
      case "wallet_switchEthereumChain":
        chainId = Number(params[0].chainId);
        emit("chainChanged", toHex(chainId));
        return null;
      case "wallet_requestPermissions":
        return [];
      case "wallet_revokePermissions":
        store?.removeItem("hushroll:demo-connected");
        return null;
      case "personal_sign":
        return account().signMessage({ message: { raw: params[0] } });
      case "eth_signTypedData_v4":
        return account().signTypedData(typeof params[1] === "string" ? JSON.parse(params[1]) : params[1]);
      case "eth_sendTransaction": {
        const t = params[0];
        const big = (v?: string) => (v ? BigInt(v) : undefined);
        // a 0.01 gwei tip: Sepolia blocks run nearly full and a 2-wei tip can wait for minutes
        return wallet.sendTransaction({ to: t.to, data: t.data, value: big(t.value), gas: big(t.gas), maxPriorityFeePerGas: 10_000_000n } as never);
      }
      default:
        return wallet.request({ method, params } as never);
    }
  },
};
