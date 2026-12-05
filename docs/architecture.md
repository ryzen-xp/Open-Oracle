# Open-Oracle: Architecture and Provider Guide

Design document for a multi-source price oracle and relayer on Stellar testnet. Status: draft v0.1. Network: testnet only.

## 1. Purpose and scope

Open-Oracle collects prices from free public data providers, validates and aggregates them off-chain, and publishes the result to a SEP-40-style oracle contract on Soroban. It resolves the contract from Caatinga deployment artifacts and keeps running through contract upgrades.

**Goals**

- Pluggable providers: adding a data source means adding one adapter file and one config entry.
- Safe publishing: only validated, fresh, multi-source prices reach the chain.
- Reliability: retries, idempotency, crash recovery and provider failover.
- Upgrade resilience: no restart after an in-place upgrade or a redeploy.

**Non-goals for v0.1**: mainnet use, decentralised publishing, paid data feeds, real-time streaming, a full RWA NAV engine.

**Trust model**: a single publisher key signs updates, so consumers must trust the operator. This is acceptable on testnet and is addressed in the roadmap (section 16).

## 2. System overview

```
 Providers (HTTP APIs, on-chain reads)
    | fetch (rate-limited, with timeouts)
    v
 Adapters --> normalize --> PricePoint
    |
    v
 Validation   (freshness, bounds, outliers)
    |
    v
 Aggregation  (median, minimum sources, flags)
    |
    v
 Publish intent (Postgres, idempotency key)
    |
    v
 Publisher    (single writer, backoff, reconcile)
    |
    v
 Oracle contract (Soroban testnet)
    ^
    | contract ID + WASM hash
 Caatinga artifact watcher (caatinga.artifacts.json)
```

| Component | Responsibility |
| --- | --- |
| Provider adapters | Fetch raw data and convert it to the canonical PricePoint |
| Engine | Validate, aggregate and decide: publish, skip or hold |
| Publisher | Submit transactions, track their state, reconcile after crashes |
| Artifact watcher | Resolve contract ID and WASM hash from Caatinga artifacts, detect lifecycle changes |
| API | Expose prices, history, health and metrics |
| Postgres | Observations, provider errors, round decisions, publish intents, contract epochs |

## 3. Round lifecycle

The service runs in rounds. A round is aligned to a fixed time bucket (the contract resolution, for example 5 minutes).

1. Fetch from every provider configured for each asset, in parallel, with per-provider timeouts.
2. Normalize into PricePoints.
3. Validate and aggregate per asset.
4. Record the decision (PUBLISH, SKIP or HOLD) with a reason.
5. For PUBLISH, write a publish intent keyed by asset and time bucket.
6. The publisher submits intents, then confirms or reconciles them.

A failed provider never fails the round. A failed asset never fails the other assets.

## 4. Provider adapter interface

Every data source implements one interface. The engine knows nothing about specific providers.

```ts
export type AssetClass = 'crypto' | 'stablecoin' | 'rwa' | 'commodity';

export interface PricePoint {
  assetId: string;      // canonical id, e.g. XLM, USDC, USDY, XAU
  price: string;        // decimal string in USD, never a float
  observedAt: number;   // unix seconds, provider time when available
  fetchedAt: number;    // unix seconds, local clock
  providerId: string;
  meta?: Record<string, unknown>;
}

export interface AdapterResult {
  points: PricePoint[];
  errors: { assetId: string; code: string; message: string }[];
}

export interface ProviderAdapter {
  readonly id: string;
  readonly supports: readonly string[];
  fetch(assetIds: readonly string[], timeoutMs: number): Promise<AdapterResult>;
}
```

**Adapter rules**

- Return partial results with per-asset errors instead of throwing for one bad asset.
- Keep the symbol mapping (canonical id to provider id) inside the adapter.
- Respect provider rate limits through the adapter request pacer.
- Never log API keys or full request URLs that contain them.
- Parse price values as decimal strings and convert with bigint arithmetic, never with floating point.

Provider adapters are implemented in `service/src/providers.ts` and enabled per asset in `service/config/assets.json`.

## 5. Provider catalog (initial)

Verify every endpoint, rate limit and regional availability from your own server before relying on it.

| Provider | Assets | Auth | Freshness | Notes |
| --- | --- | --- | --- | --- |
| CoinGecko | Listed token IDs | Optional free demo key; keyless endpoint may be rate-limited | About 1 minute | Implemented through simple-price API |
| CoinPaprika | Assets listed in its catalog | None for free ticker API | About 5 minutes | Implemented; asset coverage varies |
| DefiLlama | Supported-chain token contracts listed by the price API | None | Recent on-chain market price | Implemented for configured contract addresses |
| Coinbase Spot | Products available through its public spot-price API | None | Request time | Implemented where the product is supported |
| Kraken | USD spot markets | None for public ticker | Seconds | Implemented where the pair is supported |

Candidate adapters below are not currently enabled in the service:

| Ondo USDY oracle (EVM read) | USDY NAV | Free EVM RPC URL | On-chain | Read-only call; find the oracle address in Ondo docs and verify |
| API Ninjas metals | XAU | Free key | Last daily close on free tier | Needs a market-hours rule and a long staleness limit |
| US Treasury FiscalData | T-bill reference rates | None | Daily | Reference rates only, not token prices |
| Centrifuge GraphQL | Private-credit pool tokens | None | Indexed, with lag | Optional third RWA source |
| mock-flaky | Any | None | Configurable | Test only; forces failures for demos |

The initial backend uses a configurable watchlist in `service/config/assets.json`. It includes USDY, USYC, OUSG, PAXG, XAUT, OpenEden TBILL, Etherfuse CETES, and Reality's RNVDA tokenized stock. The configured valuation policy is secondary-market price; these feeds are not issuer NAVs. Sources are enabled per asset because free API coverage is not uniform. CETES is currently skipped if its public sources diverge beyond the configured 2% deviation threshold.

## 6. Asset registry

Assets and their rules live in configuration, not code. The running watchlist is `service/config/assets.json`; add a canonical symbol, provider-specific IDs or contract addresses, a minimum independent-source quorum, and validation rules. Numbers below are starting points to tune, not recommendations.

```json
{
  "id": "TOKEN",
  "name": "Tokenized asset name",
  "assetClass": "rwa",
  "minSources": 2,
  "maxAgeSec": 900,
  "maxDeviationPct": "2",
  "maxRoundChangePct": "5",
  "sources": [
    { "provider": "coingecko", "coinId": "provider-coin-id" },
    { "provider": "defillama", "coin": "ethereum:0xTokenContractAddress" }
  ]
}
```

Set `minSources` to one only when there is no second verified source; such a published decision is marked with the `single_source` flag.

The decimals value is the contract's fixed-point scale. Choose it once, document it, and keep it identical in the contract and the config.

## 7. Normalization

- Canonical asset IDs are the only identifiers used after the adapter boundary.
- Prices are decimal strings converted to integers at the contract's scale using bigint arithmetic with a documented rounding rule.
- Use the provider timestamp when present, otherwise the fetch time. Reject observations timestamped more than 60 seconds in the future.
- The round timestamp sent on-chain is the bucket start, not the fetch time.

## 8. Validation and aggregation

Rules apply in this order for each asset:

1. Drop failed or missing observations.
2. Drop observations older than `maxAgeSec` for the asset class.
3. Drop non-positive or malformed prices.
4. Compute the median, then drop observations further than `maxDeviationPct` from it.
5. If fewer than `minSources` remain, decide SKIP with reason `insufficient_sources` or `sources_disagree`.
6. Aggregate with the median of the remaining values.
7. Compare with the last published price. If the change exceeds `maxRoundChangePct`, decide HOLD and require confirmation in the next round before publishing.
8. A single-source decision is tagged `single_source`. Its intent is discarded if its accepted source timestamp expires before publishing.

Every decision is stored with its inputs and reason, which makes failure behaviour provable from the database.

## 9. Oracle contract

**Read interface (SEP-40 style)**: `lastprice(asset)`, `price(asset, timestamp)`, `decimals()`, `resolution()`, `assets()`, `base()`.

**Write interface (v1)**

- `set_price(asset, price, timestamp)`: publisher role only. Rejects any timestamp that is not newer than the stored one for that asset. This makes duplicate and replayed submissions harmless on-chain.
- `upgrade(new_wasm_hash)`: admin role only, for in-place upgrades.

**Roles**: keep the admin key (upgrades) and the publisher key (price writes) separate, so the key that runs unattended cannot upgrade the contract.

**Events**: `price_updated(asset, price, timestamp)` in v1. v2 adds a new event with extra fields (for example source count and flags) under a new topic name, so consumers can tell versions apart from the topic alone.

**v2 plan**: add `set_prices` (batch) and keep every v1 method working. Do not rename, reorder or change the type of existing storage keys, or the in-place upgrade will break stored data.

**State archival**: extend storage TTL on writes, and have the publisher handle archived-state errors with a restore step.

## 10. Publisher and reliability

Each intent has a unique key: asset plus time bucket. The same intent can never be created twice.

| State | Meaning | Next |
| --- | --- | --- |
| PENDING | Created, not yet sent | SUBMITTED |
| SUBMITTED | Sent, transaction hash stored | CONFIRMED, FAILED or EXPIRED |
| CONFIRMED | Included successfully | Done |
| FAILED | Rejected permanently | Alert, no retry |
| EXPIRED | Not included before expiry | New attempt, same intent key |

**Rules**

- One writer at a time, enforced with a Postgres advisory lock. Submissions are serialized per signing account, which avoids sequence-number conflicts.
- Store the transaction hash before treating a send as done. After a crash, reconcile every SUBMITTED intent by hash lookup before creating anything new.
- Classify errors as transient (timeouts, temporary RPC unavailability) or permanent (authorization failure, contract rejection). Retry only transient ones, with exponential backoff and jitter and a cap on attempts.
- Simulate before signing and surface resource-limit failures as explicit errors.
- On-chain monotonic timestamps are the second idempotency layer behind the intent key.

## 11. Caatinga integration

Caatinga keeps a deployment record (`caatinga.artifacts.json`) with contract IDs, WASM hashes, timestamps, network state and upgrade history. The service never hardcodes a contract ID and never edits this file.

**Watcher behaviour**

1. Read and validate the artifacts file at startup. Store the result as the last-known-good copy.
2. Watch the file with a short debounce. On change, parse and validate again.
3. If the new file is invalid or the configured network or contract name is missing, keep the last-known-good copy, raise an alert metric and continue.
4. If valid, compare contract ID and WASM hash with the stored values and classify the change:
   - Same ID, new hash: in-place upgrade.
   - New ID: redeploy. Read history so earlier IDs remain queryable.
   - Earlier ID restored: rollback.
5. On a change, finish or pause the current round, re-resolve, run a capability probe by simulation to see whether `set_prices` exists, choose the publishing strategy and resume without a restart.

The resolver lives in one module. The exact JSON field names must be confirmed from a real artifacts file produced by a first deploy, so only that module changes if they differ from assumptions.

The `--source` option is always an identity alias, never a raw key.

## 12. API

| Endpoint | Purpose |
| --- | --- |
| GET /prices | Latest published and candidate prices with source count and flags |
| GET /history | Published prices by asset and time range |
| GET /health | Contract ID, WASM hash, last publish, provider status, watcher status |
| GET /providers | Per-provider health, last success, error rate |
| GET /metrics | Prometheus-style counters for rounds, skips, retries, failures |

## 13. Data model

| Table | Key columns |
| --- | --- |
| provider\_observations | provider\_id, asset\_id, price, observed\_at, fetched\_at |
| rounds | asset\_id, bucket\_ts, decision, reason, source\_count, aggregate\_price |
| publish\_intents | intent\_key (unique), price, state, tx\_hash, attempts, last\_error |
| contract\_epochs | contract\_id, wasm\_hash, strategy, first\_seen\_at, change\_type |
| provider\_health | provider\_id, last\_success\_at, consecutive\_failures |

## 14. Failure evidence plan

| Scenario | Expected behaviour | Evidence to capture |
| --- | --- | --- |
| One provider down | Round continues if minimum sources remain | Round log with provider error and SKIP or PUBLISH |
| All providers for an asset down | SKIP with reason, no stale publish | Round log, no new tx |
| Process killed mid-submit | Restart reconciles by hash, exactly one on-chain update | Intent history and on-chain event count |
| Duplicate round replay | No second intent or transaction | Unique-key rejection in logs |
| Stale or deviating price | Dropped or held with logged reason | Round record |
| Artifacts file corrupted | Last-known-good kept, alert raised | Log and metric |
| In-place upgrade while running | New hash detected, strategy switched, no restart | Watcher log and epoch row |
| Redeploy while running | New ID followed, history queryable | Epoch rows for both IDs |
| RPC unavailable | Backoff retries, then recovery | Retry log and final state |

## 15. Security and key management

- Signing keys come from Stellar CLI identity aliases or a secrets manager, injected as environment variables at runtime. Nothing is committed.
- Provide `.env.example` with placeholder names only. Add `.env` to `.gitignore`.
- Run a secret scanner (for example gitleaks) as a pre-commit hook and in CI.
- Redact keys and tokens from all logs and error messages.
- Separate admin and publisher keys. Fund the publisher key minimally on testnet.
- Provider API keys are read-only and stored the same way as signing keys.
- This service is for testnet. Do not use real funds.

## 16. Extending the system

**Add a provider**

1. Create `providers/<name>.ts` implementing `ProviderAdapter`.
2. Add its symbol mapping and rate limit inside the file.
3. Register it in `providers/index.ts`.
4. Reference its id in the asset registry for each asset it should serve.
5. Add a fixture-based test with a recorded response and one failure case.

**Add an asset**: add one registry entry, make sure at least `minSources` providers support it, and add the asset to the contract with the admin key.

**Roadmap**

- Multiple publishers with an on-chain median or quorum.
- Signed provider attestations where providers support them.
- Streaming sources instead of polling.
- A NAV engine for RWAs with documented models and sources.
- Mainnet hardening: KMS or HSM keys, formal monitoring and alerting, an operations runbook.

## 17. Repository layout

```
open-oracle/
  contracts/oracle/           Rust contract (v1, v2)
  caatinga.config.ts
  caatinga.artifacts.json     managed by ctg, never edited by hand
  service/
    src/providers/            one file per adapter, plus index.ts
    src/engine/               validate, aggregate, decide
    src/publisher/            intents, submit, reconcile
    src/caatinga/             artifact watcher and resolver
    src/api/
  docs/                       this document, runbook, friction log
  scripts/                    deploy, upgrade, demo, failure scenarios
  .env.example
```

## 18. Testing

- Unit tests for each adapter using recorded responses.
- Engine tests covering every rule in section 8, including edge cases such as an even number of sources and a single remaining source.
- Integration tests against testnet for publish, confirm and reconcile.
- Scenario scripts for every row in section 14, each producing a log file kept as evidence.

## 19. Known limitations

- Single trusted publisher.
- Free data tiers carry rate limits and delays, and some free metals data is only a daily close.
- RWA coverage depends on available free sources. Anything simulated must be labelled as simulated.
- Provider endpoints, limits and terms can change, so every adapter needs health reporting and a clear failure path.
- Artifact field names are assumptions until confirmed from a real deploy.
