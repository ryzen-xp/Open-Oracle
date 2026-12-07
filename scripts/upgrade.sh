#!/usr/bin/env bash
# upgrade-demo.sh — Demonstrates continued service operation through an
# in-place contract upgrade using Caatinga's ctg upgrade command.
#
# Prerequisites:
#   - Service is already running in another terminal (npm run service:dev)
#   - CAATINGA_SOURCE is your Stellar CLI identity alias (admin key)
#   - SERVICE_URL defaults to http://127.0.0.1:8080
#
# Usage:
#   CAATINGA_SOURCE=admin SERVICE_URL=http://127.0.0.1:8080 bash scripts/upgrade-demo.sh
#
# Output is saved to docs/evidence/upgrade-v3/

set -euo pipefail

ALIAS="${CAATINGA_SOURCE:?Set CAATINGA_SOURCE to your Stellar CLI identity alias}"
SERVICE="${SERVICE_URL:-http://127.0.0.1:8080}"
OUT="docs/evidence/upgrade-v3"
mkdir -p "$OUT"

echo "=== Step 1: health BEFORE upgrade ===" | tee "$OUT/step1-before.txt"
curl -sf "$SERVICE/health" | tee -a "$OUT/step1-before.txt"
echo "" >> "$OUT/step1-before.txt"
echo "  (note the wasmHash above — it will change after upgrade)" | tee -a "$OUT/step1-before.txt"

echo ""
echo "=== Step 2: build contract ===" | tee "$OUT/step2-build.txt"
npm run contract:build 2>&1 | tee -a "$OUT/step2-build.txt"

echo ""
echo "=== Step 3: in-place upgrade via Caatinga ===" | tee "$OUT/step3-upgrade.txt"
# ctg upgrade: builds, uploads WASM, calls upgrade(new_wasm_hash) on the
# existing contract instance. Contract ID is preserved. Skipped if WASM unchanged.
npx ctg upgrade oracle --network testnet --source "$ALIAS" 2>&1 | tee -a "$OUT/step3-upgrade.txt"

echo ""
echo "Waiting 3 s for the artifact watcher to detect caatinga.artifacts.json change..."
sleep 3

echo ""
echo "=== Step 4: health AFTER upgrade (no service restart) ===" | tee "$OUT/step4-after.txt"
curl -sf "$SERVICE/health" | tee -a "$OUT/step4-after.txt"
echo "" >> "$OUT/step4-after.txt"
echo "  (wasmHash and contractVersion should reflect the new build)" | tee -a "$OUT/step4-after.txt"

echo ""
echo "=== Step 5: contract_epochs table ===" | tee "$OUT/step5-epochs.txt"
psql "$DATABASE_URL" \
  -c "SELECT network, contract_id, wasm_hash, contract_version, change_type, strategy, first_seen_at FROM contract_epochs ORDER BY first_seen_at;" \
  2>&1 | tee -a "$OUT/step5-epochs.txt"

echo ""
echo "Evidence saved to $OUT/"
echo ""
echo "Expected service log line (confirms no restart needed):"
echo "  Caatinga oracle artifact updated (upgrade): <contractId> <newWasmHash>"
