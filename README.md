<h1 align="center">Open Oracle</h1>

<p align="center"><strong>A multi-source real-world asset price oracle for Stellar and Soroban.</strong></p>
<p align="center">Collects public market data from five providers, validates it off-chain through quorum and freshness checks, and publishes verified RWA prices to a SEP-40 Soroban oracle on Stellar testnet.</p>

<p align="center">
  <a href="#-safety-and-limitations"><img src="https://img.shields.io/badge/network-Stellar%20Testnet-blue" alt="Network: Stellar Testnet"></a>
  <a href="contracts/oracle"><img src="https://img.shields.io/badge/contracts-Soroban-7C3AED" alt="Contracts: Soroban"></a>
  <a href="service"><img src="https://img.shields.io/badge/backend-Node.js%2020%2B-22C55E" alt="Backend: Node.js 20+"></a>
  <a href="#-getting-started"><img src="https://img.shields.io/badge/database-PostgreSQL-4169E1" alt="Database: PostgreSQL"></a>
  <a href="https://caatinga.xyz/"><img src="https://img.shields.io/badge/deployment-Caatinga-28734F" alt="Deployment: Caatinga"></a>
</p>

<p align="center">
  <a href="#-about">About</a> ·
  <a href="#-architecture">Architecture</a> ·
  <a href="#-supported-assets-and-sources">Assets</a> ·
  <a href="#-use-the-oracle-in-your-contract">Use in your contract</a> ·
  <a href="#-api">API</a> ·
  <a href="#-getting-started">Getting started</a> ·
  <a href="docs/architecture.md">Architecture guide</a>
</p>

> [!WARNING]
> Configured for **Stellar testnet only**. Do not use real funds or mainnet credentials.

---

## ✨ About

Open-Oracle polls five free public data providers every five minutes, validates observations through freshness windows, source quorum, and outlier filtering, then publishes the resulting median price to a SEP-40 Soroban oracle contract on Stellar testnet.

The contract ID is resolved at runtime from `caatinga.artifacts.json` — never hardcoded. When the contract is upgraded or redeployed via Caatinga, the service detects the change and continues publishing without a restart.

---

## 🏗 Architecture

```mermaid
%%{init: {"theme": "base", "themeVariables": {"background": "#1B1B1B", "fontFamily": "Inter, ui-sans-serif, system-ui", "fontSize": "16px", "lineColor": "#A78BFA", "textColor": "#F8FAFC"}, "flowchart": {"nodeSpacing": 65, "rankSpacing": 90, "diagramPadding": 28, "curve": "linear"}}}%%
flowchart LR
    Sources["Public market data<br/>CoinGecko · CoinPaprika · DefiLlama<br/>Coinbase Spot · Kraken"]
    Registry["RWA asset registry<br/>source mappings · quorum"]
    Adapters["Rate-limited provider adapters"]
    Worker["Scheduled price worker"]
    Engine["Freshness · quorum · median checks"]
    DB[("PostgreSQL<br/>rounds · observations · intents")]
    Publisher["Single-writer publisher"]
    Oracle[["Soroban oracle<br/>Stellar testnet"]]
    Artifacts["Caatinga deployment artifacts"]
    Watcher["Contract artifact watcher"]
    API["Fastify read API"]
    Clients["Applications and operators"]

    Sources e1@--> Adapters
    Registry e2@--> Adapters
    Adapters e3@--> Worker
    Worker e4@--> Engine
    Engine e5@-->|PUBLISH / HOLD / SKIP| DB
    DB e6@-->|pending intents| Publisher
    Publisher e7@--> Oracle
    Artifacts e8@--> Watcher
    Watcher e9@--> Publisher
    DB e10@--> API
    Clients e11@--> API

    classDef source fill:#1D4ED8,stroke:#93C5FD,color:#FFFFFF
    classDef config fill:#0F766E,stroke:#5EEAD4,color:#FFFFFF
    classDef serviceNode fill:#6D28D9,stroke:#C4B5FD,color:#FFFFFF
    classDef storage fill:#0E7490,stroke:#67E8F9,color:#FFFFFF
    classDef chain fill:#B45309,stroke:#FCD34D,color:#FFFFFF
    classDef apiNode fill:#334155,stroke:#CBD5E1,color:#FFFFFF
    classDef flow stroke:#A78BFA,stroke-width:2px,stroke-dasharray:8\,5,stroke-dashoffset:600,animation:dash 24s linear infinite
    class Sources source
    class Registry config
    class Adapters,Worker,Engine,Publisher,Watcher serviceNode
    class DB storage
    class Oracle,Artifacts chain
    class API,Clients apiNode
    class e1,e2,e3,e4,e5,e6,e7,e8,e9,e10,e11 flow
```

1. The worker fetches each configured asset from every provider in parallel, once per five-minute round.
2. The engine validates freshness, filters outliers, checks quorum, and computes the median. It decides `PUBLISH`, `HOLD`, or `SKIP` and writes the decision with its full inputs to PostgreSQL.
3. For `PUBLISH`, a unique intent (asset + time bucket key) is written. The publisher holds an advisory lock, signs the transaction, and submits it to the Soroban RPC.
4. The artifact watcher monitors `caatinga.artifacts.json`. A new WASM hash means an in-place upgrade; a new contract ID means a redeploy. Either way the publisher adapts without a restart.

---

## 📊 Supported assets and sources

The asset registry is `service/config/assets.json`. Add or remove assets there.

| Symbol | Asset |
| --- | --- |
| USDY | Ondo US Dollar Yield |
| USYC | Circle USYC |
| OUSG | Ondo Short-Term U.S. Government Treasuries |
| PAXG | PAX Gold |
| XAUT | Tether Gold |
| TBILL | OpenEden TBILL |
| CETES | Etherfuse CETES |
| USTRY | Etherfuse US Treasury Notes |
| RNVDA | Reality NVIDIA tokenized stock |
| AAPLON | Apple tokenized stock (Ondo) |
| AMZNON | Amazon tokenized stock (Ondo) |
| MSFTON | Microsoft tokenized stock (Ondo) |
| GOOGLON | Alphabet Class A tokenized stock (Ondo) |
| METAON | Meta Platforms tokenized stock (Ondo) |
| TSLAON | Tesla tokenized stock (Ondo) |
| NVDAON | NVIDIA tokenized stock (Ondo) |
| SGOVON | iShares 0-3 Month Treasury Bond ETF (Ondo) |
| SHYON | iShares 1-3 Year Treasury Bond ETF (Ondo) |
| IEFON | iShares 7-10 Year Treasury Bond ETF (Ondo) |
| USFRON | WisdomTree Floating Rate Treasury Fund (Ondo) |
| XAUM | Matrixdock Gold |
| SPYX | S&P 500 tokenized stock (xStock) |
| QQQX | Nasdaq tokenized ETF (xStock) |
| AAPLX | Apple tokenized stock (xStock) |
| TSLAX | Tesla tokenized stock (xStock) |

| Provider | Notes |
| --- | --- |
| CoinGecko | Optional demo key; keyless use may be rate-limited |
| CoinPaprika | Public endpoint; catalog coverage varies |
| DefiLlama | Configured by chain and token address |
| Coinbase | Used where a matching product is available |
| Kraken | Used where a matching USD pair is available |

Each asset has its own `minSources`, `maxAgeSec`, `maxDeviationPct`, and `maxRoundChangePct`. A provider returning data does not make a price publishable on its own — the observation must also be fresh and agree with enough other sources.

---

## 🔌 Use the oracle in your contract

Full step-by-step guide: [`docs/use-the-oracle.md`](docs/use-the-oracle.md)

**Live testnet contract ID:**

```
CBXYFB5XSDRDRMZ5MBICL226IYUZEFSJI6QVS527ZT2JXYQJU6GYJ4RW
```

> This ID is managed by Caatinga. If the oracle is redeployed the ID changes — check `caatinga.artifacts.json` or `GET /health` for the current value.

The oracle implements [SEP-40](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0040.md). Prices are stored as `i128` integers scaled by `10^decimals` (currently `10^14`). Key read methods:

```rust
fn lastprice(env: Env, asset: Asset) -> Option<PriceData>
fn lastprices(env: Env, assets: Vec<Asset>) -> Vec<Option<PriceData>>
fn decimals(env: Env) -> u32   // 14
fn resolution(env: Env) -> u32 // 300 (seconds per round)
```

Quick check from the CLI:

```sh
stellar contract invoke \
  --id CBXYFB5XSDRDRMZ5MBICL226IYUZEFSJI6QVS527ZT2JXYQJU6GYJ4RW \
  --network testnet \
  --source <any-testnet-identity> \
  -- lastprice --asset '{"Other": "USDY"}'
```

---

## 🔌 API

Default: `127.0.0.1:8080`. Configure with `HOST` and `PORT`.

| Endpoint | Purpose |
| --- | --- |
| `GET /assets` | Configured assets, source quorum, and mapped providers |
| `GET /prices` | Latest published prices and current candidates |
| `GET /history?asset=USDY` | Published price history for one asset |
| `GET /health` | Database, provider, contract ID, WASM hash, and registration status |
| `GET /providers` | Per-provider health, last success, error rate |
| `GET /metrics` | Prometheus-formatted service metrics |

---

## 🚀 Getting started

### Prerequisites

- Node.js 20 or newer and npm
- PostgreSQL (local or managed, e.g. Railway)
- A funded Stellar testnet publisher key
- An admin testnet key if enabling automatic asset registration

### 1. Install

```sh
git clone <repo-url> && cd open-oracle
npm install
cp .env.example .env
```

### 2. Configure environment

Edit `.env`. Minimum required:

```sh
DATABASE_URL=postgres://open_oracle:change-me@localhost:5432/open_oracle
PUBLISHER_SECRET_KEY=S...   # testnet secret, never commit this
NETWORK=testnet
```

Set `AUTO_REGISTER_ASSETS=true` and `ADMIN_SECRET_KEY=S...` to register assets on first start. `COINGECKO_API_KEY` is optional but reduces rate-limiting.

### 3. Deploy the contract (first time only)

```sh
npm run contract:build
npx ctg deploy oracle --network testnet --source <identity-alias>
```

`--source` is a Stellar CLI identity alias (`stellar keys generate`), never a raw secret key. Caatinga writes the contract ID and WASM hash to `caatinga.artifacts.json` — the service reads from there automatically.

### 4. Start the service

```sh
npm run service:dev        # development
npm run build && npm start # compiled
```

The service creates its PostgreSQL tables, starts the HTTP API on `HOST:PORT` (default `127.0.0.1:8080`), and begins the five-minute polling loop.

```sh
curl http://127.0.0.1:8080/health
curl http://127.0.0.1:8080/prices
```

### Deploy to Railway

Connect the repository as a Node.js service and attach a PostgreSQL database. Required variables:

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Railway PostgreSQL reference |
| `PUBLISHER_SECRET_KEY` | Funded testnet publisher secret |
| `HOST` | `0.0.0.0` |
| `NETWORK` | `testnet` |

Railway provides `PORT` automatically. Railway uses `npm run build` / `npm start` via Railpack.

---

## 🧰 Development

```sh
npm run service:build      # compile TypeScript
npm run service:test       # run unit and integration tests
npm run contract:build     # build the Soroban contract (requires Rust + wasm32 target)
```

To add an asset, add one entry to `service/config/assets.json` with at least `minSources` verified provider IDs, then register it with the contract admin key (or set `AUTO_REGISTER_ASSETS=true`).

---

## 🛡 Safety and limitations

- Testnet only. Never use mainnet credentials or real funds.
- Single trusted publisher key — inject it only at runtime, never commit it.
- Prices are secondary-market quotes, not issuer NAVs.
- Provider rate limits, freshness, and asset coverage can change.
- Insufficient quorum, stale data, or excessive source disagreement prevents publication rather than publishing an unverified price.

---

## 📁 Repository layout

```text
contracts/oracle/              Soroban oracle contract (Rust)
service/config/                Asset watchlist and provider mappings
service/src/                   Worker, API, validation, database, publisher
docs/architecture.md           Full backend architecture and provider guide
docs/use-the-oracle.md         How to read prices from your Soroban contract
docs/bounty.md                 Caatinga bounty submission details
docs/caatinga-friction-log.md  Caatinga friction log
caatinga.config.ts             Caatinga deployment configuration
caatinga.artifacts.json        Managed by Caatinga — never edited by hand
.env.example                   Environment variable template
```
