#!/usr/bin/env bash

# Full end-to-end reproduction script for Open Oracle
#
# Records: install → doctor → build contract → test contract →
#          test service → deploy → verify on-chain → start service
#


set -euo pipefail

NETWORK="${NETWORK:-testnet}"
SOURCE="${SOURCE:-admin}"

echo "========================================"
echo " Open Oracle — Full Reproduction Run"
echo " Network : $NETWORK"
echo " Identity: $SOURCE"
echo "========================================"

# ── 1. Install dependencies ──────────────────────────────────────────────────
echo ""
echo "[ 1/8 ] Installing npm dependencies..."
npm ci

# ── 2. Doctor (pre-flight check) ─────────────────────────────────────────────
echo ""
echo "[ 2/8 ] Running Caatinga doctor..."
npm run doctor || true   # expected non-zero before first deploy

# ── 3. Build contract ────────────────────────────────────────────────────────
echo ""
echo "[ 3/8 ] Building Soroban oracle contract..."
npm run contract:build

# ── 4. Contract tests ────────────────────────────────────────────────────────
echo ""
echo "[ 4/8 ] Running Rust contract tests..."
cargo test --manifest-path contracts/oracle/Cargo.toml

# ── 5. Service tests ─────────────────────────────────────────────────────────
echo ""
echo "[ 5/8 ] Building and testing TypeScript service..."
npm run service:build
npm run service:test

# ── 6. Deploy (first time) or upgrade (subsequent runs) ─────────────────────
echo ""
echo "[ 6/8 ] Deploying / upgrading oracle contract on $NETWORK..."
export STELLAR_NETWORK_PASSPHRASE="Test SDF Network ; September 2015"

# First deploy: ctg deploy creates the contract instance.
# Subsequent runs: ctg upgrade performs an in-place upgrade (same contract ID,
# new WASM hash) using the contract's admin-gated upgrade() function.
# Using --if-changed means the upgrade is skipped when the WASM is unchanged.
if npx ctg deploy oracle --network "$NETWORK" --source "$SOURCE" 2>&1 | grep -q "\[skipped\]"; then
  echo "  Contract already deployed — running in-place upgrade..."
  npx ctg upgrade oracle --network "$NETWORK" --source "$SOURCE" --if-changed
fi

# Helper: invoke a read-only contract function and return just the numeric result.
# --source is required by stellar CLI even for simulated read-only calls.
# Info lines (ℹ️ …) go to stdout too; grep to the bare integer.
contract_read() {
  local id="$1" fn="$2"
  stellar contract invoke \
    --id "$id" \
    --network "$NETWORK" \
    --source "$SOURCE" \
    --network-passphrase "$STELLAR_NETWORK_PASSPHRASE" \
    -- "$fn" 2>/dev/null \
    | grep -E '^[0-9]+$' | head -1
}
# ── 7. Verify on-chain state ─────────────────────────────────────────────────
echo ""
echo "[ 7/8 ] Verifying on-chain contract state..."
CONTRACT_ID=$(node -e "const a=require('./caatinga.artifacts.json');console.log(a.networks.testnet.contracts.oracle.contractId)")

RESOLUTION=$(contract_read "$CONTRACT_ID" resolution)
VERSION=$(contract_read "$CONTRACT_ID" version)
DECIMALS=$(contract_read "$CONTRACT_ID" decimals)

echo "  Contract ID : $CONTRACT_ID"
echo "  version()   : $VERSION   (expected 4)"
echo "  resolution(): $RESOLUTION  (expected 1800)"
echo "  decimals()  : $DECIMALS  (expected 14)"

if [ "$RESOLUTION" != "1800" ] || [ "$DECIMALS" != "14" ]; then
  echo ""
  echo "ERROR: on-chain values do not match expected. Aborting."
  exit 1
fi

# ── 8. Summary ───────────────────────────────────────────────────────────────
echo "[ 8/8 ] All steps complete."
echo ""
echo "========================================"
echo " All steps passed."
echo ""
echo " Start the service:"
echo "   npm run service:dev          # development"
echo "   npm run build && npm start   # compiled"
echo ""
echo " Check it is healthy:"
echo "   curl http://127.0.0.1:8080/health"
echo "   curl http://127.0.0.1:8080/prices"
echo ""
echo " Required environment variables (set in .env):"
echo "   DATABASE_URL          postgres connection string"
echo "   PUBLISHER_SECRET_KEY  funded testnet secret key"
echo "   NETWORK               testnet"
echo "   ROUND_INTERVAL_SEC    1800"
echo "========================================"
