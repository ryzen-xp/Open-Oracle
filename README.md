# Open-Oracle

Multi-source price oracle and relayer on Stellar testnet. Deployed and managed with [Caatinga](https://caatinga.xyz/).

- Design: [docs/architecture.md](docs/architecture.md)
- Contract: `contracts/oracle` (Rust/Soroban)
- CLI: `npm run doctor`, `npm run build`, `npm run deploy` (uses `npx ctg` under the hood)

First deploy:

```sh
npx ctg build
npx ctg deploy oracle --network testnet --source <identity-alias>
```

`--source` is always a Stellar CLI identity alias, never a raw key.
