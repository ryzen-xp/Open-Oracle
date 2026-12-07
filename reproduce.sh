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
echo "[ 7/9 ] Verifying on-chain contract state..."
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

# ── 8. Live on-chain price feed ─────────────────────────────────────────────
echo ""
echo "[ 8/9 ] Fetching live RWA prices from the oracle contract..."
echo ""

# Read decimals once for formatting.
DECIMALS_VAL=$(stellar contract invoke \
  --id "$CONTRACT_ID" --network "$NETWORK" \
  --network-passphrase "$STELLAR_NETWORK_PASSPHRASE" \
  -- decimals 2>/dev/null | tail -1)

# Inline Node script: reads every registered asset symbol, calls lastprice for
# each, formats the i128 integer as a decimal using DECIMALS, and prints a table.
node --input-type=module << EOF
import { execSync } from "node:child_process";

const CONTRACT_ID = "$CONTRACT_ID";
const NETWORK     = "$NETWORK";
const PASSPHRASE  = "Test SDF Network ; September 2015";
const DECIMALS    = Number("$DECIMALS_VAL");
const SCALE       = 10n ** BigInt(DECIMALS);

function invoke(args) {
  try {
    const out = execSync(
      \`stellar contract invoke --id \${CONTRACT_ID} --network \${NETWORK} --network-passphrase "\${PASSPHRASE}" -- \${args} 2>/dev/null\`,
      { encoding: "utf8" }
    );
    return out.split("\\n").filter(Boolean).at(-1)?.trim() ?? "";
  } catch { return ""; }
}

// Get all registered asset symbols from the contract.
const assetsRaw = invoke("assets");
// Output is a JSON-like array: ["Other(\"USDY\")", ...] or a Soroban display format.
// Extract quoted symbols with a regex.
const symbols = [...assetsRaw.matchAll(/"([A-Z0-9]{1,32})"/g)].map(m => m[1]);

if (symbols.length === 0) {
  console.log("  No assets registered on-chain yet. Run the service to register them.");
  process.exit(0);
}

const COL_SYM   = 10;
const COL_PRICE = 24;
const COL_TS    = 24;
const COL_AGE   = 12;

function pad(s, n) { return String(s).padEnd(n); }
function rpad(s, n) { return String(s).padStart(n); }

function fmt(raw) {
  // raw is an i128 integer string
  const v = BigInt(raw);
  const whole = v / SCALE;
  const frac  = (v % SCALE).toString().padStart(DECIMALS, "0").replace(/0+$/, "");
  return frac ? \`\${whole}.\${frac}\` : whole.toString();
}

const now = Math.floor(Date.now() / 1000);
const rows = [];

for (const sym of symbols) {
  const raw = invoke(\`lastprice --asset '{"Other": "\${sym}"}'\`);
  if (!raw || raw === "null" || raw === "None") {
    rows.push({ sym, price: "(no data)", ts: "-", age: "-" });
    continue;
  }
  // Soroban output: {"price":123456,"timestamp":1796543100} or similar
  const priceMatch = raw.match(/"price"\s*:\s*(-?\d+)/);
  const tsMatch    = raw.match(/"timestamp"\s*:\s*(\d+)/);
  if (!priceMatch || !tsMatch) {
    rows.push({ sym, price: raw.slice(0, 20), ts: "-", age: "-" });
    continue;
  }
  const price  = fmt(priceMatch[1]);
  const ts     = Number(tsMatch[1]);
  const age    = now - ts;
  const ageStr = age < 3600 ? \`\${Math.floor(age/60)}m ago\` : \`\${Math.floor(age/3600)}h ago\`;
  const tsStr  = new Date(ts * 1000).toISOString().replace("T"," ").slice(0,19);
  rows.push({ sym, price, ts: tsStr, age: ageStr });
}

const header = pad("SYMBOL", COL_SYM) + rpad("PRICE (USD)", COL_PRICE) + pad("PUBLISHED AT (UTC)", COL_TS) + pad("AGE", COL_AGE);
const divider = "-".repeat(COL_SYM + COL_PRICE + COL_TS + COL_AGE);

console.log("  " + header);
console.log("  " + divider);
for (const r of rows) {
  console.log("  " + pad(r.sym, COL_SYM) + rpad(r.price, COL_PRICE) + pad(r.ts, COL_TS) + pad(r.age, COL_AGE));
}
console.log("  " + divider);
console.log(\`  \${rows.filter(r => r.price !== "(no data)").length} of \${rows.length} assets have live prices.\`);
EOF

# ── 9. Summary ───────────────────────────────────────────────────────────────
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
