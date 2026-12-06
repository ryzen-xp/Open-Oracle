#!/usr/bin/env bash
# Scenario C: Block one provider by overriding its base URL to an unreachable
# address, verify the round continues when minSources are still met.

set -euo pipefail

SERVICE="${SERVICE_URL:-http://127.0.0.1:8080}"
OUT="docs/evidence/failure-scenarios/03-provider-down"
mkdir -p "$OUT"

echo "=== Before: provider health ===" | tee "$OUT/before.txt"
curl -sf "$SERVICE/providers" | tee -a "$OUT/before.txt"
echo "" >> "$OUT/before.txt"

echo ""
echo "ACTION: Restart the service with COINGECKO_API_BASE=http://127.0.0.1:19999"
echo "  (a port where nothing is listening)"
echo ""
echo "Expected behaviour:"
echo "  - coingecko provider shows consecutiveFailures > 0 in /providers"
echo "  - Rounds that have >= minSources from other providers still PUBLISH"
echo "  - Rounds with only coingecko as a source SKIP with reason=insufficient_sources"
echo ""
echo "=== After one round: check providers and recent round outcomes ==="
echo "  curl $SERVICE/providers"
echo "  curl $SERVICE/prices"
echo ""
echo "Paste output of both into $OUT/after.txt"
