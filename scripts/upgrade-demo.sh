#!/usr/bin/env bash
# upgrade-demo.sh — Run with the service already started.
# Demonstrates continued operation after an in-place contract upgrade to v3.
#
# Prerequisites:
#   - npm start (or npm run service:dev) is running in another terminal
#   - ctg (Caatinga CLI) is installed and on PATH
#   - CAATINGA_SOURCE is set to your Stellar CLI identity alias
#   - SERVICE_URL defaults to http://127.0.0.1:8080
#
# Usage:
#   CAATINGA_SOURCE=alice SERVICE_URL=http://127.0.0.1:8080 bash scripts/upgrade-demo.sh
#
# Output is written to docs/evidence/upgrade-v3/

set -euo pipefail

ALIAS="${CAATINGA_SOURCE:?Set CAATINGA_SOURCE to your Stellar CLI identity alias}"
SERVICE="${SERVICE_URL:-http://127.0.0.1:8080}"
OUT="docs/evidence/upgrade-v3"
mkdir -p "$OUT"

echo "=== Step 1: health before upgrade ===" | tee "$OUT/step1-before.txt"
curl -sf "$SERVICE/health" | tee -a "$OUT/step1-before.txt"
echo "" >> "$OUT/step1-before.txt"

echo "=== Step 2: build contract ===" | tee "$OUT/step2-build.txt"
npm run contract:build 2>&1 | tee -a "$OUT/step2-build.txt"

echo "=== Step 3: deploy (in-place upgrade) ===" | tee "$OUT/step3-deploy.txt"
npx ctg deploy oracle --network testnet --source "$ALIAS" 2>&1 | tee -a "$OUT/step3-deploy.txt"

echo "Waiting 5 s for watcher to detect artifact change..."
sleep 5

echo "=== Step 4: health after upgrade ===" | tee "$OUT/step4-after.txt"
curl -sf "$SERVICE/health" | tee -a "$OUT/step4-after.txt"
echo "" >> "$OUT/step4-after.txt"

echo "=== Step 5: contract_epochs rows ===" | tee "$OUT/step5-epochs.txt"
psql "$DATABASE_URL" -c "SELECT network, contract_id, wasm_hash, contract_version, change_type, strategy, first_seen_at FROM contract_epochs ORDER BY first_seen_at;" 2>&1 | tee -a "$OUT/step5-epochs.txt"

echo ""
echo "Evidence saved to $OUT/"
echo "Paste all files from that directory into docs/evidence/upgrade-v3/ and commit."
