-- Open-Oracle v3 schema.
-- Only crash-recovery state is durable; everything re-fetchable lives in memory.

-- in_flight_batch: one row per submitted transaction; used for crash-safe
-- reconciliation by hash on restart.
CREATE TABLE IF NOT EXISTS in_flight_batch (
  batch_id      TEXT PRIMARY KEY,          -- asset:bucketTs of the first intent
  bucket_ts     BIGINT NOT NULL,
  tx_hash       TEXT NOT NULL,
  tx_xdr        TEXT NOT NULL,
  intent_keys   JSONB NOT NULL DEFAULT '[]'::jsonb,
  state         TEXT NOT NULL CHECK (state IN ('SUBMITTED', 'CONFIRMED', 'FAILED')),
  attempts      INTEGER NOT NULL DEFAULT 1,
  last_error    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS in_flight_batch_state
  ON in_flight_batch (state)
  WHERE state = 'SUBMITTED';

-- contract_epochs: one row per observed (network, contractId, wasmHash) triple.
-- Retained forever; cheap to query for the upgrade-demo evidence.
CREATE TABLE IF NOT EXISTS contract_epochs (
  id               BIGSERIAL PRIMARY KEY,
  network          TEXT NOT NULL,
  contract_id      TEXT NOT NULL,
  wasm_hash        TEXT NOT NULL,
  contract_version INTEGER,
  change_type      TEXT NOT NULL,
  strategy         TEXT NOT NULL,
  first_seen_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (network, contract_id, wasm_hash)
);
