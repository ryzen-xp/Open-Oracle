#!/usr/bin/env bash
# Scenario A: kill the process after the tx is persisted but before confirmation,
# then restart and show reconcile-by-hash and exactly one on-chain update.
#
# This is a manual procedure — run each step in order and paste output to
# docs/evidence/failure-scenarios/01-crash/

set -euo pipefail

SERVICE="${SERVICE_URL:-http://127.0.0.1:8080}"
OUT="docs/evidence/failure-scenarios/01-crash"
mkdir -p "$OUT"

echo "=== Before crash: show SUBMITTED rows in in_flight_batch ==="
psql "$DATABASE_URL" -c "SELECT batch_id, state, tx_hash, attempts FROM in_flight_batch;" | tee "$OUT/before.txt"

echo ""
echo "ACTION: Kill the service with SIGKILL (kill -9 <pid>) after the next"
echo "        'Submitted price batch' log line and before 'Confirmed price batch'."
echo "        Then restart the service with: npm start"
echo ""
echo "Expected log line after restart:"
echo "  Confirmed price batch <hash> (N assets)"
echo ""
echo "=== After restart: show CONFIRMED rows ==="
echo "(run this after the service restarts and processes one reconcile cycle)"
echo ""
echo "psql \$DATABASE_URL -c \"SELECT batch_id, state, attempts, tx_hash FROM in_flight_batch ORDER BY created_at DESC LIMIT 5;\"" | tee "$OUT/command.txt"
