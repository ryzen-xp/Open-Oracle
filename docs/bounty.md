# Caatinga Bounty Submission

**Challenge:** Build a backend service, automation system or AI agent that interacts with Soroban smart contracts deployed through Caatinga. The service must use versioned deployment artifacts to resolve contract IDs and remain reliable throughout contract lifecycle changes.

---

## Rules checklist

| Requirement | Where it is implemented |
| --- | --- |
| **Deploy at least one Soroban contract using Caatinga** | `contracts/oracle/` is the Soroban contract (Rust, VERSION=3). `caatinga.config.ts` is the Caatinga configuration. Run `npx ctg deploy oracle --network testnet --source <alias>` to deploy. |
| **Resolve contract IDs from Caatinga artifacts instead of hardcoding them** | `service/src/artifacts.ts` reads and validates `caatinga.artifacts.json` at startup and on every file change. The contract ID is never written in service code. See the grep verify section below. |
| **Demonstrate continued backend operation after a contract upgrade** | See [Contract upgrade demo](#contract-upgrade-demo) below. The artifact watcher detects the new WASM hash within 150 ms, calls `verifyContract` to confirm the new version, writes a `contract_epochs` row, and continues publishing without a restart. |
| **Implement appropriate error handling, retries and idempotency** | Publish intents have a unique key (`asset:bucketTs`) as an in-memory idempotency layer; the on-chain monotonic timestamp is the second layer. Provider-level retries use exponential backoff (500 ms × 2^attempt, up to 3 attempts). After a crash, every `SUBMITTED` batch in `in_flight_batch` is reconciled by transaction hash before new work begins. |
| **Document secure key management without committing secrets** | See [`docs/key-management.md`](key-management.md). `.env.example` has placeholder names only. `.env` is in `.gitignore`. `gitleaks` runs as a pre-commit hook and in CI. Admin and publisher separation is documented and scripted; it requires the operator to execute the steps in `docs/key-management.md`. |
| **Provide a runnable backend service** | See [Getting started](../README.md#-getting-started) in the README. `npm install && npm start` starts the API and worker after the database is ready. |

### Honest notes

- **Provider errors**: errors are held in memory (`ServiceState.recordProviderFailure`) for the current process lifetime, not persisted to the database. The `/providers` endpoint reads from in-memory state.
- **Admin/publisher separation**: the contract was initially deployed with the same address for admin and publisher. Separation requires the operator to run the steps in `docs/key-management.md`. Until that is done, the same key acts as both.
- **jitter on publish retries**: provider-level retries use deterministic backoff (500 ms × 2^attempt). Publish-level retries happen via `reconcileSubmitted` on the next worker cycle (every 10 s), which is effectively jittered by when the cycle runs. No explicit random jitter is added.
- **HOLD state**: not persisted to the database. Losing the process forgets the HOLD, costing one extra confirmation round. This is the safe direction (the service waits one more round before publishing a large price change).

---

## Deliverables

| Deliverable | Location |
| --- | --- |
| **Public GitHub repository** | This repository |
| **Backend startup instructions** | [README — Getting started](../README.md#-getting-started) |
| **Contract deployment configuration and artifacts** | `caatinga.config.ts`, `caatinga.artifacts.json` |
| **Demonstration of contract upgrade while service is running** | [Contract upgrade demo](#contract-upgrade-demo) below; evidence in `docs/evidence/upgrade-v3/` |
| **Evidence of failure handling** | [Failure handling evidence](#failure-handling-evidence) below; scripts in `scripts/failure-scenarios/` |
| **Demo video** | _(coming soon)_ |
| **Caatinga friction log** | [`docs/caatinga-friction-log.md`](caatinga-friction-log.md) |

---

## Contract upgrade demo

**Step 1 — confirm the service is running**

```sh
curl http://127.0.0.1:8080/health
# "wasmHash": "<v2 hash>", "contractVersion": 2
```

**Step 2 — make a contract change and rebuild**

The contract is already at VERSION=3. For a future upgrade, edit `contracts/oracle/src/constants.rs` (bump VERSION), then:

```sh
npm run contract:build
```

**Step 3 — upgrade in place via Caatinga**

```sh
npx ctg upgrade oracle --network testnet --source <identity-alias>
```

`ctg upgrade` builds the contract, uploads the new WASM, and calls the contract's `upgrade(new_wasm_hash)` function. The contract ID is preserved. Caatinga updates `caatinga.artifacts.json` with the new WASM hash and records `upgradeStrategy: "in-place"` in the history.

**Step 4 — observe the service adapt without a restart**

```
[service log] Caatinga oracle artifact updated (upgrade): <contractId> <newWasmHash>
```

```sh
curl http://127.0.0.1:8080/health
# "wasmHash": "<new hash>", "contractVersion": <new version>
```

Run `scripts/upgrade-demo.sh` to capture all steps automatically and save output to `docs/evidence/upgrade-v3/`.

---

## Failure handling evidence

| Scenario | Behaviour |
| --- | --- |
| One provider returns an error | Round continues if `minSources` are still met; the error is in memory and visible at `/providers` |
| All sources for an asset fail | Decision is `SKIP` with reason `insufficient_sources`; nothing is published for that asset |
| Process killed during transaction submit | On restart, every `SUBMITTED` row in `in_flight_batch` is reconciled by transaction hash before new intents are created; exactly one on-chain update results |
| Duplicate round replay | The unique intent key (`asset:bucketTs`) prevents double submission both in-memory and via the on-chain monotonic timestamp guard |
| Price deviates more than `maxRoundChangePct` | Decision is `HOLD`; a second agreeing round is required before publishing |
| `caatinga.artifacts.json` temporarily invalid | Last-known-good contract ID is kept; `artifactParseFailures` counter incremented; visible at `/metrics` and `/health` |
| In-place contract upgrade | New WASM hash detected within 150 ms; `contract_epochs` row written; `contractVersion` updated; publishing resumes without restart |
| Soroban RPC temporarily unavailable during send | Batch stays `SUBMITTED` in `in_flight_batch`; reconciled on next worker cycle |

Run the scripts in `scripts/failure-scenarios/` to produce evidence for scenarios A, B, and C. Paste output into `docs/evidence/failure-scenarios/`.
