import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider, createConfig as createWagmiConfig, http, injected } from "wagmi";
import { ZamaProvider } from "@zama-fhe/react-sdk";
import { createConfig as createZamaConfig } from "@zama-fhe/react-sdk/wagmi";
import { web } from "@zama-fhe/sdk/web";
import { NETS } from "./chain.ts";
import { demoWallet } from "./demo.ts";
import { App } from "./App.tsx";
import "./styles.css";

const { sepolia, bsc } = NETS;

export const wagmiConfig = createWagmiConfig({
  chains: [sepolia.viem, bsc.viem],
  connectors: [injected(), injected({ target: { id: "hushroll-demo", name: "Public test account", provider: demoWallet as never } })],
  transports: { 11155111: http(sepolia.rpc), 97: http(bsc.rpc) },
});

const zamaConfig = createZamaConfig({
  chains: [sepolia.fhe, bsc.fhe],
  wagmiConfig,
  relayers: { [sepolia.fhe.id]: web(), [bsc.fhe.id]: web() },
} as never);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={new QueryClient()}>
        <ZamaProvider config={zamaConfig}>
          <App />
        </ZamaProvider>
      </QueryClientProvider>
    </WagmiProvider>
  </StrictMode>,
);
