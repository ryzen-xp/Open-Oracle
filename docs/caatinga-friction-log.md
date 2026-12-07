# Caatinga Friction Log

Bounty deliverable. Records rough edges, surprises, and workarounds encountered while using Caatinga to deploy and manage the Open Oracle contract.

---

## Format

Each entry has:
- **When** — phase of work (first deploy, upgrade, CI, etc.)
- **What happened** — exact friction point
- **Workaround** — what we did to get past it
- **Suggested fix** — what would remove the friction

---

## Entries

### 1. Artifact field names not documented before first deploy

**When:** Pre-deploy, writing `service/src/artifacts.ts`.

**What happened:** The exact JSON structure of `caatinga.artifacts.json` is not described in the Caatinga docs before you run your first deploy. The service needs to parse this file at startup, so the field paths (`networks.<network>.contracts.<name>.contractId`, `wasmHash`, etc.) had to be assumed, then confirmed from the actual file after the first deploy run.

**Workaround:** Wrote the resolver with a strict schema validator. Kept the last-known-good copy in memory so a stale or malformed file on disk does not take down the service.

**Suggested fix:** Publish a JSON Schema or a documented example of the artifacts file in the Caatinga docs so integrators can write resolvers before their first deploy.

---

### 2. `--source` must be an identity alias, not a secret key

**When:** First deploy attempt.

**What happened:** Passing `--source S...` (a raw secret key) to `npx ctg deploy` fails. The `--source` flag expects a Stellar CLI identity alias.

**Workaround:** Created an identity first with `stellar keys generate publisher --network testnet`, then used `--source publisher`.

**Suggested fix:** The error message could say "provide a Stellar CLI identity alias, not a raw key" instead of a generic flag error.

---

### 3. No dry-run or simulation mode for deploy

**When:** First deploy, CI setup.

**What happened:** There is no `ctg deploy --dry-run` or `ctg simulate` to validate the deployment config and constructor args before spending testnet XLM and waiting for the transaction.

**Workaround:** Validated constructor args by running `stellar contract invoke --simulate` manually against a locally-compiled WASM before invoking Caatinga.

**Suggested fix:** Add a `--dry-run` flag that simulates the deployment transaction and reports resource usage and constructor call results without submitting.

---

### 4. Artifact file is rewritten entirely on each upgrade

**When:** In-place upgrade.

**What happened:** Every `ctg deploy` overwrites the full `caatinga.artifacts.json` atomically. The artifact watcher must handle the brief moment where the file is empty or partially written if the deploy races with a read.

**Workaround:** The watcher debounces the file-watch event by 200 ms and falls back to the last-known-good copy if the new parse fails.

**Suggested fix:** Write to a temp file and rename atomically, or document that the file write is atomic so integrators can rely on it.

---

### 5. No event or webhook for upgrade completion

**When:** Upgrade while service is running.

**What happened:** The service detects upgrades by watching the artifacts file. There is no push notification, webhook, or event stream from Caatinga to signal that a deploy or upgrade completed.

**Workaround:** File watcher on `caatinga.artifacts.json` with a 150 ms debounce works fine for local and Railway deployments where the artifacts file is on the same filesystem.

**Suggested fix:** A `ctg events` command or a webhook configuration in `caatinga.config.ts` would let remote services react to upgrades without needing filesystem access.

---

_Log is updated as new friction is encountered. Last updated: 2026-12-05._

---

### 6. Bindings must be regenerated after every contract change

**When:** Contract upgrade to v3 (added `set_paused`, changed storage layout).

**What happened:** The generated TypeScript client in `service/src/contracts/generated/oracle/` does not automatically reflect new contract methods. After adding `set_paused` to the interface, the generated bindings had to be regenerated with `npx ctg build oracle` before the service could call the new method.

**Workaround:** Run `npx ctg build oracle` as part of the upgrade workflow. The generated files are in `.gitignore` downstream guidance but are committed here for portability.

**Suggested fix:** A post-deploy hook or a `ctg build` step in the upgrade workflow documentation would prevent this being missed.

---

### 7. Multisig signing source for ctg deploy — untested

**When:** Phase 5 key management (admin multisig rotation).

**What happened:** Whether `ctg deploy oracle --source <multisig-account-alias>` works with a multisig signing account (where multiple signatures are required) is untested. The `--source` flag takes a Stellar CLI identity alias, which typically controls a single key.

**Workaround:** Upgrades may need to be done via `stellar contract invoke upgrade` with manual multi-signature assembly if `ctg deploy` does not support multisig sources.

**Suggested fix:** Document whether `ctg deploy --source` supports multisig accounts, and add an example if so.

---

### 8. `ctg deploy` silently skips upgrades — use `ctg upgrade` instead

**When:** Every reproduce run after the initial deploy.

**What happened:** `ctg deploy oracle` says `[skipped] oracle — already deployed on testnet` even when the local WASM has changed. The correct command for in-place upgrades is `ctg upgrade oracle`, which calls `upgrade(new_wasm_hash)` on the existing contract. `ctg deploy` is only for the first deploy; subsequent WASM changes require `ctg upgrade`.

**Workaround:** Switched all scripts and docs to use `ctg upgrade oracle --if-changed` for subsequent runs.

**Suggested fix:** The `ctg deploy` skip message could say "Use `ctg upgrade` to update the WASM of an existing contract" instead of just "already deployed".
