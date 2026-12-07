#!/usr/bin/env bash

# Full end-to-end reproduction script for Open Oracle
#
# Records: install → doctor → build contract → test contract →
#          test service → deploy → verify on-chain → start service
#
# Usage:
#   NETWORK=testnet SOURCE=admin bash reproduce.sh
#
# Requirements:
#   - Rust + wasm32v1-none target  (rustup target add wasm32v1-none)
#   - Node.js 20+
#   - Stellar CLI                  (stellar --version)
#   - Caatinga CLI                 (npx ctg --version)
#   - PostgreSQL running and DATABASE_URL set
#   - PUBLISHER_SECRET_KEY set (funded testnet key)
#   - Stellar CLI identity alias matching SOURCE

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

# ── 6. Deploy / upgrade to testnet ──────────────────────────────────────────
echo ""
echo "[ 6/8 ] Deploying oracle contract to $NETWORK..."
export STELLAR_NETWORK_PASSPHRASE="Test SDF Network ; September 2015"
npx ctg deploy oracle --network "$NETWORK" --source "$SOURCE"

# If Caatinga skips because it thinks nothing changed but the on-chain
# resolution is still 300, force the upgrade manually:
ONCHAIN_RES=$(stellar contract invoke \
  --id "$(node -e "const a=require('./caatinga.artifacts.json');console.log(a.networks.testnet.contracts.oracle.contractId)")" \
  --network "$NETWORK" \
  --network-passphrase "$STELLAR_NETWORK_PASSPHRASE" \
  -- resolution 2>/dev/null | tail -1 || echo "unknown")

if [ "$ONCHAIN_RES" != "1800" ]; then
  echo ""
  echo "  On-chain resolution is '$ONCHAIN_RES', expected 1800."
  echo "  Forcing upgrade via stellar CLI..."
  CONTRACT_ID=$(node -e "const a=require('./caatinga.artifacts.json');console.log(a.networks.testnet.contracts.oracle.contractId)")
  NEW_HASH=$(stellar contract upload \
    --network "$NETWORK" \
    --source "$SOURCE" \
    --network-passphrase "$STELLAR_NETWORK_PASSPHRASE" \
    --wasm contracts/oracle/target/wasm32v1-none/release/oracle.wasm \
    2>/dev/null | tail -1)
  stellar contract invoke \
    --id "$CONTRACT_ID" \
    --network "$NETWORK" \
    --source "$SOURCE" \
    --network-passphrase "$STELLAR_NETWORK_PASSPHRASE" \
    --send=yes \
    -- upgrade --new_wasm_hash "$NEW_HASH"
  echo "  Upgrade complete. New WASM hash: $NEW_HASH"
  # Patch the artifacts file so the service watcher picks up the new hash.
  node -e "
    const fs = require('fs');
    const a = JSON.parse(fs.readFileSync('caatinga.artifacts.json','utf8'));
    a.networks.testnet.contracts.oracle.wasmHash = '$NEW_HASH';
    a.networks.testnet.contracts.oracle.metadata.checksum = '$NEW_HASH';
    a.networks.testnet.contracts.oracle.metadata.timestamp = new Date().toISOString();
    fs.writeFileSync('caatinga.artifacts.json', JSON.stringify(a, null, 2));
  "
  echo "  caatinga.artifacts.json updated."
fi

# ── 7. Verify on-chain state ─────────────────────────────────────────────────
echo ""
echo "[ 7/8 ] Verifying on-chain contract state..."
CONTRACT_ID=$(node -e "const a=require('./caatinga.artifacts.json');console.log(a.networks.testnet.contracts.oracle.contractId)")

RESOLUTION=$(stellar contract invoke \
  --id "$CONTRACT_ID" --network "$NETWORK" \
  --network-passphrase "$STELLAR_NETWORK_PASSPHRASE" \
  -- resolution 2>/dev/null | tail -1)

VERSION=$(stellar contract invoke \
  --id "$CONTRACT_ID" --network "$NETWORK" \
  --network-passphrase "$STELLAR_NETWORK_PASSPHRASE" \
  -- version 2>/dev/null | tail -1)

DECIMALS=$(stellar contract invoke \
  --id "$CONTRACT_ID" --network "$NETWORK" \
  --network-passphrase "$STELLAR_NETWORK_PASSPHRASE" \
  -- decimals 2>/dev/null | tail -1)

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
