<h1 align="center">Open Oracle</h1>

<p align="center"><strong>A multi-source real-world asset price oracle for Stellar and Soroban.</strong></p>
<p align="center">Collect public market data, validate it off-chain, and publish verified prices to the Stellar testnet oracle.</p>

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
  <a href="#-supported-assets-and-sources">Assets and sources</a> ·
  <a href="#-getting-started">Getting started</a> ·
  <a href="#-api">API</a> ·
  <a href="docs/architecture.md">Architecture guide</a>
</p>

> [!WARNING]
> This service and its Soroban contract are configured for **Stellar testnet only**. Do not use real funds or mainnet credentials.

## ✨ About

Open-Oracle gathers secondary-market prices for a configurable list of tokenized real-world assets (RWAs). It polls public data providers, checks freshness and source agreement, stores round decisions in PostgreSQL, and publishes eligible prices to the Soroban oracle contract.

The service is designed to fail safely: if an asset does not meet its configured source quorum or validation rules, the round is held or skipped instead of publishing an unverified price. These feeds represent market prices, **not issuer NAVs or investment advice**.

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

## 📊 Supported assets and sources

The starter registry is in [`service/config/assets.json`](service/config/assets.json). Add or update assets there; provider support and market coverage vary.

| Symbol | Asset |
| --- | --- |
| USDY | Ondo US Dollar Yield |
| USYC | Circle USYC |
| OUSG | Ondo Short-Term U.S. Government Treasuries |
| PAXG | PAX Gold |
| XAUT | Tether Gold |
| TBILL | OpenEden TBILL |
| CETES | Etherfuse CETES |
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

| Provider | Integration | Notes |
| --- | --- | --- |
| CoinGecko | Simple Price API | Optional demo key; keyless use may be rate-limited |
| CoinPaprika | Ticker API | Public endpoint; catalog coverage varies |
| DefiLlama | Token price API | Configured by chain and token address |
| Coinbase | Public Spot API | Used where a matching product is available |
| Kraken | Public ticker API | Used where a matching USD pair is available |

Each asset has its own source quorum, freshness window, deviation limit, and round-change limit. A provider returning data does not by itself make a price publishable: the observation must also be fresh and agree with enough other configured sources.

The worker fetches each configured asset/provider once per five-minute round. It retries only failed asset fetches, up to three attempts; successful sources are not fetched again during that round, including after a service restart. Confirmed on-chain batches trigger PostgreSQL cleanup of superseded round and provider history. The latest confirmed price, latest candidate round, latest hold, current-round fetch results, and active intents are retained for the API and safety checks.

## 🚀 Getting started

### Prerequisites

- Node.js 20 or newer and npm
- PostgreSQL
- A funded Stellar testnet publisher key
- An admin testnet key if enabling automatic asset registration

### 1. Install and configure

```sh
npm install
cp .env.example .env
```

Set `DATABASE_URL` and `PUBLISHER_SECRET_KEY` in your local `.env`. Never commit `.env` or paste private keys into chat. `COINGECKO_API_KEY` is optional.

The deployed testnet oracle starts with no registered assets. Register the configured symbolic assets with the admin key, or explicitly set `AUTO_REGISTER_ASSETS=true` and provide `ADMIN_SECRET_KEY`. The currently deployed contract uses the same admin and publisher address; use the corresponding testnet key for both until the contract roles are rotated.

### 2. Start the API and worker

```sh
npm run service:dev
```

The service initializes its PostgreSQL tables, starts the HTTP API, and begins polling providers. For a compiled run:

```sh
npm run build
npm start
```

### Deploy the backend to Railway

Deploy the repository root as a Node.js service. Railpack uses `npm run build` to compile the backend and detects `npm start` to launch it. Configure these service variables in Railway:

- `DATABASE_URL`: connect this service to a Railway PostgreSQL database and use its `DATABASE_URL` reference
- `PUBLISHER_SECRET_KEY`: funded Stellar testnet publisher secret
- `HOST=0.0.0.0`
- `NETWORK=testnet`

Railway provides `PORT` automatically. Set `ADMIN_SECRET_KEY` only when `AUTO_REGISTER_ASSETS=true`; `COINGECKO_API_KEY` is optional. Once deployed, expose the service with a Railway public domain and check `/health`. The service runs its worker continuously and publishes on its five-minute schedule.

### 3. Build and deploy the contract

```sh
npm run contract:build
npx ctg deploy oracle --network testnet --source <identity-alias>
```

`--source` must be a Stellar CLI identity alias, never a raw secret key. Deployment artifacts are managed by Caatinga in `caatinga.artifacts.json`.

## 🔌 API

The default listen address is `127.0.0.1:8080`. Configure it with `HOST` and `PORT`.

| Endpoint | Purpose |
| --- | --- |
| `GET /assets` | Configured assets, source quorum, and mapped providers |
| `GET /prices` | Latest published prices and current candidates |
| `GET /history?asset=USDY` | Published price history for one configured asset |
| `GET /health` | Database, provider, contract, and asset-registration status |
| `GET /providers` | Per-provider health information |
| `GET /metrics` | Prometheus-formatted service metrics |

Example:

```sh
curl http://127.0.0.1:8080/prices
curl "http://127.0.0.1:8080/history?asset=USDY&limit=100"
```

## 🧰 Development

```sh
npm run service:build
npm run service:test
```

The tests cover exact decimal conversion, asset registry validation, failed-source retries, source quorum, freshness, outlier filtering, and confirmation of large price changes.

To add an asset, provide its canonical symbol and verified provider-specific IDs or chain addresses in `service/config/assets.json`. Configure at least the required number of distinct sources, then register the symbolic asset with the contract. New or trending assets are not added automatically; verify their market identity and provider mappings first.

## 🔐 Safety and limitations

- Testnet only; the publisher key must be funded with testnet XLM.
- The service uses a single trusted publisher key; protect it and inject it only at runtime.
- Prices are secondary-market quotes, not issuer NAVs.
- Provider rate limits, data freshness, and supported assets can change.
- Insufficient quorum, stale data, or excessive source disagreement prevents publication.
- Review [`docs/architecture.md`](docs/architecture.md) for design details and operational behavior.

## 📁 Repository layout

```text
contracts/oracle/       Soroban oracle contract
service/config/         Asset watchlist and provider mappings
service/src/            Worker, API, validation, database, and publisher
docs/architecture.md    Backend architecture and provider guide
.env.example            Environment variable template
```
