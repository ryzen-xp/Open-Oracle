#!/usr/bin/env bash
# Scenario B: Corrupt caatinga.artifacts.json temporarily, verify the service
# keeps last-known-good and increments the parse-failure metric.

set -euo pipefail

SERVICE="${SERVICE_URL:-http://127.0.0.1:8080}"
ARTIFACT="${CAATINGA_ARTIFACTS_PATH:-./caatinga.artifacts.json}"
OUT="docs/evidence/failure-scenarios/02-corrupt-artifact"
mkdir -p "$OUT"

echo "=== Before corruption ===" | tee "$OUT/before.txt"
curl -sf "$SERVICE/health" | tee -a "$OUT/before.txt"
echo "" >> "$OUT/before.txt"
BEFORE_FAILURES=$(curl -sf "$SERVICE/metrics" | grep artifact_parse_failures | awk '{print $2}')
echo "artifact_parse_failures before: $BEFORE_FAILURES" | tee -a "$OUT/before.txt"

echo ""
echo "=== Corrupting artifact file ==="
cp "$ARTIFACT" "$ARTIFACT.bak"
echo "not valid json" > "$ARTIFACT"
sleep 1  # let watcher fire

echo "=== After corruption ===" | tee "$OUT/after-corrupt.txt"
curl -sf "$SERVICE/health" | tee -a "$OUT/after-corrupt.txt"
echo "" >> "$OUT/after-corrupt.txt"
AFTER_FAILURES=$(curl -sf "$SERVICE/metrics" | grep artifact_parse_failures | awk '{print $2}')
echo "artifact_parse_failures after corruption: $AFTER_FAILURES" | tee -a "$OUT/after-corrupt.txt"

echo ""
echo "=== Restoring artifact file ==="
cp "$ARTIFACT.bak" "$ARTIFACT"
sleep 1

echo "=== After restoration ===" | tee "$OUT/after-restore.txt"
curl -sf "$SERVICE/health" | tee -a "$OUT/after-restore.txt"
echo "" >> "$OUT/after-restore.txt"

echo "Evidence saved to $OUT/"
echo "Expected: contractId unchanged through corruption, parse_failures incremented by 1."
