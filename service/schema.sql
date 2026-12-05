CREATE TABLE IF NOT EXISTS provider_observations (
  id BIGSERIAL PRIMARY KEY,
  round_bucket BIGINT NOT NULL,
  provider_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  price NUMERIC NOT NULL,
  observed_at BIGINT NOT NULL,
  fetched_at BIGINT NOT NULL,
  UNIQUE (round_bucket, provider_id, asset_id)
);

CREATE INDEX IF NOT EXISTS provider_observations_asset_time
  ON provider_observations (asset_id, observed_at DESC);

CREATE TABLE IF NOT EXISTS provider_errors (
  id BIGSERIAL PRIMARY KEY,
  round_bucket BIGINT NOT NULL,
  provider_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  code TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (round_bucket, provider_id, asset_id)
);

CREATE TABLE IF NOT EXISTS rounds (
  id BIGSERIAL PRIMARY KEY,
  asset_id TEXT NOT NULL,
  bucket_ts BIGINT NOT NULL,
  source_observed_at BIGINT,
  decision TEXT NOT NULL CHECK (decision IN ('PUBLISH', 'SKIP', 'HOLD')),
  reason TEXT,
  source_count INTEGER NOT NULL,
  aggregate_price NUMERIC,
  flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (asset_id, bucket_ts)
);

CREATE TABLE IF NOT EXISTS publish_intents (
  intent_key TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL,
  bucket_ts BIGINT NOT NULL,
  source_observed_at BIGINT,
  price NUMERIC NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('PENDING', 'SUBMITTED', 'CONFIRMED', 'FAILED', 'EXPIRED')),
  tx_hash TEXT,
  tx_xdr TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS publish_intents_ready
  ON publish_intents (next_attempt_at, created_at)
  WHERE state IN ('PENDING', 'EXPIRED', 'SUBMITTED');

CREATE TABLE IF NOT EXISTS contract_epochs (
  id BIGSERIAL PRIMARY KEY,
  network TEXT NOT NULL,
  contract_id TEXT NOT NULL,
  wasm_hash TEXT NOT NULL,
  strategy TEXT NOT NULL,
  change_type TEXT NOT NULL,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (network, contract_id, wasm_hash)
);

CREATE TABLE IF NOT EXISTS provider_health (
  provider_id TEXT PRIMARY KEY,
  last_success_at TIMESTAMPTZ,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
