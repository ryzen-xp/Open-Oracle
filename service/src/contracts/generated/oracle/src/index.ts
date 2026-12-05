import "./caatinga-polyfills.js";
export { Client } from "./client.js";
export * from "./types.js";

export const networks = {
  testnet: {
    networkPassphrase: "Test SDF Network ; September 2015",
    contractId: "CBXYFB5XSDRDRMZ5MBICL226IYUZEFSJI6QVS527ZT2JXYQJU6GYJ4RW",
  },
} as const;