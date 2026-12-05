# Caatinga Bounty Submission

**Challenge:** Build a backend service, automation system or AI agent that interacts with Soroban smart contracts deployed through Caatinga. The service must use versioned deployment artifacts to resolve contract IDs and remain reliable throughout contract lifecycle changes.

---

## Rules checklist

| Requirement | Where it is implemented |
| --- | --- |
| **Deploy at least one Soroban contract using Caatinga** | `contracts/oracle/` is the Soroban contract. `caatinga.config.ts` is the Caatinga configuration. Run `npx ctg deploy oracle --network testnet --source <alias>` to deploy. |
| **Resolve contract IDs from Caatinga artifacts instead of hardcoding them** | `service/src/artifacts.ts` reads `caatinga.artifacts.json` at startup and on every file change. The contract ID is never written in code. |
| **Demonstrate continued backend operation after a contract upgrade** | See [Contract upgrade demo](#contract-upgrade-demo) below. The artifact watcher detects the new WASM hash, switches strategy, and continues without a restart. |
| **Implement appropriate error handling, retries and idempotency** | Publish intents have a unique key (asset + time bucket) so the same price is never submitted twice. Transient RPC errors trigger exponential backoff with jitter. After a crash, every `SUBMITTED` intent is reconciled by transaction hash before new work begins. |
| **Document secure key management without committing secrets** | See [Key management](#key-management) below. `.env.example` holds placeholder names only. `.env` is in `.gitignore`. Keys are injected as environment variables at runtime. |
| **Provide a runnable backend service** | See the [Getting started](../README.md#-getting-started) section in the README. `npm install && npm start` starts the API and worker. |

---

## Deliverables

| Deliverable | Location |
| --- | --- |
| **Public GitHub repository** | This repository |
| **Backend startup instructions** | [README — Getting started](../README.md#-getting-started) |
| **Contract deployment configuration and artifacts** | `caatinga.config.ts`, `caatinga.artifacts.json` |
| **Demonstration of contract upgrade while service is running** | [Contract upgrade demo](#contract-upgrade-demo) below |
| **Evidence of failure handling** | [Failure handling evidence](#failure-handling-evidence) below |
| **Demo video** | _(coming soon)_ |
| **Caatinga friction log** | [`docs/caatinga-friction-log.md`](caatinga-friction-log.md) |

---

## Contract upgrade demo

This demonstrates continued backend operation after a contract upgrade.

**Step 1 — confirm the service is running and publishing**

```sh
curl http://127.0.0.1:8080/health
# "wasmHash": "5c5f3a23..." in the contract section
```

**Step 2 — make a contract change and rebuild**

Edit `contracts/oracle/src/lib.rs` (e.g. bump the version string), then:

```sh
npm run contract:build
```

**Step 3 — upgrade the contract in place**

```sh
npx ctg deploy oracle --network testnet --source <identity-alias>
```

Caatinga performs an in-place `upgrade()` call because the contract ID already exists. It writes the new WASM hash to `caatinga.artifacts.json`.

**Step 4 — observe the service adapt without a restart**

The artifact watcher detects the file change, compares the WASM hash, logs the upgrade event, and writes a new row to the `contract_epochs` table. The publisher continues with the same contract ID.

```sh
curl http://127.0.0.1:8080/health
# "wasmHash": "<new hash>" — updated automatically, service never stopped
```

---

## Failure handling evidence

| Scenario | Behaviour |
| --- | --- |
| One provider returns an error | Round continues if `minSources` are still met; the error is recorded in `provider_observations` |
| All sources for an asset fail | Decision is `SKIP` with reason `insufficient_sources`; nothing is published for that asset |
| Process killed during transaction submit | On restart, every `SUBMITTED` intent is reconciled by transaction hash before new intents are created |
| Duplicate round replay | The unique intent key (asset + time bucket) prevents a second submission at the database level |
| Price deviates more than `maxRoundChangePct` | Decision is `HOLD`; a second agreeing round is required before publishing |
| `caatinga.artifacts.json` temporarily invalid | Last-known-good contract ID is kept; an alert metric is raised; the service keeps running |
| In-place contract upgrade | WASM hash updated in memory; `contract_epochs` row written; publishing resumes with no restart |
| Soroban RPC temporarily unavailable | Exponential backoff with jitter up to the configured attempt cap; intent stays `SUBMITTED` for reconciliation |

Full design detail for each scenario is in [`docs/architecture.md`](architecture.md) section 14.

---

## Key management

- `.env` is in `.gitignore` and is never committed.
- `.env.example` contains only placeholder variable names, no values.
- Signing keys are injected as environment variables at runtime: `PUBLISHER_SECRET_KEY` and `ADMIN_SECRET_KEY`.
- The Caatinga `--source` flag always takes a **Stellar CLI identity alias** (`stellar keys generate`), never a raw secret key on the command line.
- Admin and publisher roles use **separate keys** so the unattended publisher cannot upgrade the contract.
- In production, replace env variable injection with a secrets manager (AWS Secrets Manager, HashiCorp Vault, Railway secret references) and rotate after any suspected exposure.
- Keys are never logged, printed, or included in error messages.
