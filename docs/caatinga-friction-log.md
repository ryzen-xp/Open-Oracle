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

**Workaround:** File watcher on `caatinga.artifacts.json` with a short debounce works fine for local and Railway deployments where the artifacts file is on the same filesystem.

**Suggested fix:** A `ctg events` command or a webhook configuration in `caatinga.config.ts` would let remote services react to upgrades without needing filesystem access.

---

_Log is updated as new friction is encountered. Last updated: 2026-12-05._
