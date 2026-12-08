import { defineConfig } from "@caatinga/core";

export default defineConfig({
  project: "Open-Oracle",
  defaultNetwork: "testnet",
  contracts: {
    oracle: {
      path: "./contracts/oracle",
      wasm: "./contracts/oracle/target/wasm32v1-none/release/oracle.wasm",
      deployArgs: {
        admin: "${source.address}",
        publisher: "${source.address}",
      },
    },
  },
  networks: {
    testnet: {
      rpcUrl: "https://soroban-testnet.stellar.org",
      networkPassphrase: "Test SDF Network ; September 2015",
    },
    mainnet: {
      rpcUrl: "https://mainnet.sorobanrpc.com",
      networkPassphrase: "Public Global Stellar Network ; September 2015",
    },
  },
  frontend: {
    bindingsOutput: "./service/src/contracts/generated",
  },
  postDeployRead: [
    {
      contract: "oracle",
      method: "decimals",
      kind: "read",
      expect: { matcher: "equals", value: "14" },
    },
    {
      contract: "oracle",
      method: "resolution",
      kind: "read",
      expect: { matcher: "equals", value: "1800" },
    },
  ],
});
