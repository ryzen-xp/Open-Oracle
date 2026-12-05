import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";
import type { AdapterResult, ProviderAdapter, ProviderHealth, RoundDecision } from "./types.js";

const { Pool } = pg;
const LOCK_ID = 0x4f524143;
const SCHEMA_PATHS = [
  fileURLToPath(new URL("../schema.sql", import.meta.url)),
  fileURLToPath(new URL("../../schema.sql", import.meta.url)),
];

async function readSchema(): Promise<string> {
  for (const schemaPath of SCHEMA_PATHS) {
    try {
      return await readFile(schemaPath, "utf8");
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    }
  }
  throw new Error("Could not locate service/schema.sql");
}

export interface PriceObservation {
  assetId: string;
  price: string;
  observedAt: number;
  fetchedAt: number;
  providerId: string;
}

export interface PublishIntent {
  intentKey: string;
  assetId: string;
  bucketTs: number;
  sourceObservedAt: number;
  price: string;
  state: "PENDING" | "SUBMITTED" | "CONFIRMED" | "FAILED" | "EXPIRED";
  txHash: string | null;
  txXdr: string | null;
  attempts: number;
}

export class Database {
  readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString, max: 10 });
  }

  async initialize(): Promise<void> {
    const schema = await readSchema();
    await this.pool.query(schema);
    await this.pool.query("ALTER TABLE publish_intents ADD COLUMN IF NOT EXISTS tx_xdr TEXT");
    await this.pool.query("ALTER TABLE publish_intents ADD COLUMN IF NOT EXISTS source_observed_at BIGINT");
    await this.pool.query("ALTER TABLE rounds ADD COLUMN IF NOT EXISTS source_observed_at BIGINT");
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async withPublisherLock<T>(work: () => Promise<T>): Promise<{ locked: boolean; value?: T }> {
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query<{ locked: boolean }>(
        "SELECT pg_try_advisory_lock($1) AS locked",
        [LOCK_ID],
      );
      if (!rows[0]?.locked) return { locked: false };
      try {
        return { locked: true, value: await work() };
      } finally {
        await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]);
      }
    } finally {
      client.release();
    }
  }

  async recordProviderResult(provider: ProviderAdapter, result: AdapterResult, roundBucket: number): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      for (const point of result.points) {
        await client.query(
          "DELETE FROM provider_errors WHERE round_bucket = $1 AND provider_id = $2 AND asset_id = $3",
          [roundBucket, point.providerId, point.assetId],
        );
        await client.query(
          `INSERT INTO provider_observations
            (round_bucket, provider_id, asset_id, price, observed_at, fetched_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (round_bucket, provider_id, asset_id)
           DO UPDATE SET price = EXCLUDED.price, observed_at = EXCLUDED.observed_at,
             fetched_at = EXCLUDED.fetched_at`,
          [roundBucket, point.providerId, point.assetId, point.price, point.observedAt, point.fetchedAt],
        );
      }
      for (const error of result.errors) {
        await client.query(
          `INSERT INTO provider_errors (round_bucket, provider_id, asset_id, code, message)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (round_bucket, provider_id, asset_id)
           DO UPDATE SET code = EXCLUDED.code, message = EXCLUDED.message, created_at = NOW()`,
          [roundBucket, provider.id, error.assetId, error.code, error.message.slice(0, 1000)],
        );
      }

      const providerFailed = result.errors.length > 0;
      const providerSucceeded = result.points.length > 0;
      const lastError = result.errors[0]?.message.slice(0, 500) ?? null;
      await client.query(
        `INSERT INTO provider_health (provider_id, last_success_at, consecutive_failures, last_error, updated_at)
         VALUES ($1, CASE WHEN $2 THEN NOW() ELSE NULL END, CASE WHEN $3 THEN 1 ELSE 0 END, $4, NOW())
         ON CONFLICT (provider_id) DO UPDATE SET
           last_success_at = CASE WHEN $2 THEN NOW() ELSE provider_health.last_success_at END,
           consecutive_failures = CASE WHEN $3 THEN provider_health.consecutive_failures + 1 ELSE 0 END,
           last_error = CASE WHEN $3 THEN $4 ELSE NULL END,
           updated_at = NOW()`,
        [provider.id, providerSucceeded, providerFailed, lastError],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async getProviderObservations(providerId: string, roundBucket: number): Promise<PriceObservation[]> {
    const { rows } = await this.pool.query<{
      asset_id: string;
      price: string;
      observed_at: string;
      fetched_at: string;
      provider_id: string;
    }>(
      `SELECT asset_id, price::text AS price, observed_at, fetched_at, provider_id
       FROM provider_observations WHERE provider_id = $1 AND round_bucket = $2`,
      [providerId, roundBucket],
    );
    return rows.map((row) => ({
      assetId: row.asset_id,
      price: row.price,
      observedAt: Number(row.observed_at),
      fetchedAt: Number(row.fetched_at),
      providerId: row.provider_id,
    }));
  }

  async saveRound(decision: RoundDecision): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rowCount } = await client.query(
        `INSERT INTO rounds (asset_id, bucket_ts, source_observed_at, decision, reason, source_count, aggregate_price, flags)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         ON CONFLICT (asset_id, bucket_ts) DO NOTHING`,
        [decision.assetId, decision.bucketTs, decision.sourceObservedAt, decision.decision, decision.reason, decision.sourceCount, decision.price, JSON.stringify(decision.flags)],
      );
      if (rowCount === 1 && decision.decision === "PUBLISH" && decision.price !== null) {
        const intentKey = `${decision.assetId}:${decision.bucketTs}`;
        await client.query(
          `INSERT INTO publish_intents (intent_key, asset_id, bucket_ts, source_observed_at, price, state)
           VALUES ($1, $2, $3, $4, $5, 'PENDING')
           ON CONFLICT (intent_key) DO NOTHING`,
          [intentKey, decision.assetId, decision.bucketTs, decision.sourceObservedAt, decision.price],
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async getPreviousPublished(assetId: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ price: string }>(
      `SELECT price::text AS price FROM publish_intents
       WHERE asset_id = $1 AND state = 'CONFIRMED'
       ORDER BY bucket_ts DESC LIMIT 1`,
      [assetId],
    );
    return rows[0]?.price ?? null;
  }

  async getPreviousHold(assetId: string): Promise<{ bucketTs: number; price: string } | null> {
    const { rows } = await this.pool.query<{ bucket_ts: string; aggregate_price: string | null }>(
      `SELECT bucket_ts, aggregate_price::text AS aggregate_price
       FROM rounds WHERE asset_id = $1 AND decision = 'HOLD'
       ORDER BY bucket_ts DESC LIMIT 1`,
      [assetId],
    );
    const row = rows[0];
    if (!row?.aggregate_price) return null;
    return { bucketTs: Number(row.bucket_ts), price: row.aggregate_price };
  }

  async getPendingIntents(): Promise<PublishIntent[]> {
    const { rows } = await this.pool.query<{
      intent_key: string;
      asset_id: string;
      bucket_ts: string;
      source_observed_at: string | null;
      price: string;
      state: PublishIntent["state"];
      tx_hash: string | null;
      tx_xdr: string | null;
      attempts: number;
    }>(
      `SELECT intent_key, asset_id, bucket_ts, source_observed_at, price::text AS price, state, tx_hash, tx_xdr, attempts
       FROM publish_intents WHERE state IN ('PENDING', 'EXPIRED')
         AND attempts < 5 AND next_attempt_at <= NOW()
       ORDER BY created_at ASC`,
    );
    return rows.map((row) => ({
      intentKey: row.intent_key,
      assetId: row.asset_id,
      bucketTs: Number(row.bucket_ts),
      sourceObservedAt: Number(row.source_observed_at ?? 0),
      price: row.price,
      state: row.state,
      txHash: row.tx_hash,
      txXdr: row.tx_xdr,
      attempts: row.attempts,
    }));
  }

  async getSubmittedIntents(): Promise<PublishIntent[]> {
    const { rows } = await this.pool.query<{
      intent_key: string;
      asset_id: string;
      bucket_ts: string;
      source_observed_at: string | null;
      price: string;
      state: PublishIntent["state"];
      tx_hash: string | null;
      tx_xdr: string | null;
      attempts: number;
    }>(
      `SELECT intent_key, asset_id, bucket_ts, source_observed_at, price::text AS price, state, tx_hash, tx_xdr, attempts
       FROM publish_intents WHERE state = 'SUBMITTED' ORDER BY created_at ASC`,
    );
    return rows.map((row) => ({
      intentKey: row.intent_key,
      assetId: row.asset_id,
      bucketTs: Number(row.bucket_ts),
      sourceObservedAt: Number(row.source_observed_at ?? 0),
      price: row.price,
      state: row.state,
      txHash: row.tx_hash,
      txXdr: row.tx_xdr,
      attempts: row.attempts,
    }));
  }

  async markBatchSubmitted(intentKeys: readonly string[], txHash: string, txXdr: string): Promise<void> {
    if (intentKeys.length === 0) throw new Error("Cannot submit an empty publish batch");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rowCount } = await client.query(
        `UPDATE publish_intents SET state = 'SUBMITTED', tx_hash = $2, tx_xdr = $3,
          attempts = attempts + 1, updated_at = NOW()
         WHERE intent_key = ANY($1::text[]) AND state IN ('PENDING', 'EXPIRED')`,
        [intentKeys, txHash, txXdr],
      );
      if (rowCount !== intentKeys.length) {
        throw new Error(`Expected to mark ${intentKeys.length} batch intents submitted, updated ${rowCount ?? 0}`);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async confirmBatchAndPrune(intentKeys: readonly string[]): Promise<void> {
    if (intentKeys.length === 0) throw new Error("Cannot confirm an empty publish batch");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rowCount } = await client.query(
        `UPDATE publish_intents SET state = 'CONFIRMED', last_error = NULL, updated_at = NOW()
         WHERE intent_key = ANY($1::text[]) AND state = 'SUBMITTED'`,
        [intentKeys],
      );
      if (rowCount !== intentKeys.length) {
        throw new Error(`Expected to confirm ${intentKeys.length} batch intents, updated ${rowCount ?? 0}`);
      }

      const { rows } = await client.query<{ bucket_ts: string }>(
        "SELECT MAX(bucket_ts)::text AS bucket_ts FROM publish_intents WHERE intent_key = ANY($1::text[])",
        [intentKeys],
      );
      const bucketTs = Number(rows[0]?.bucket_ts);
      if (!Number.isSafeInteger(bucketTs) || bucketTs <= 0) {
        throw new Error("Confirmed batch has an invalid bucket timestamp");
      }

      await client.query("DELETE FROM provider_observations WHERE round_bucket < $1", [bucketTs]);
      await client.query("DELETE FROM provider_errors WHERE round_bucket < $1", [bucketTs]);
      await client.query(
        `DELETE FROM publish_intents older
         WHERE older.state = 'CONFIRMED' AND EXISTS (
           SELECT 1 FROM publish_intents newer
           WHERE newer.asset_id = older.asset_id AND newer.state = 'CONFIRMED'
             AND newer.bucket_ts > older.bucket_ts
         )`,
      );
      await client.query(
        `WITH keep_rounds AS (
           SELECT id FROM (
             SELECT DISTINCT ON (asset_id) id FROM rounds ORDER BY asset_id, bucket_ts DESC
           ) latest_round
           UNION
           SELECT id FROM (
             SELECT DISTINCT ON (asset_id) id FROM rounds
             WHERE decision = 'HOLD' ORDER BY asset_id, bucket_ts DESC
           ) latest_hold
           UNION
           SELECT id FROM (
             SELECT DISTINCT ON (r.asset_id) r.id FROM rounds r
             JOIN publish_intents i ON i.asset_id = r.asset_id AND i.bucket_ts = r.bucket_ts
             WHERE i.state = 'CONFIRMED' ORDER BY r.asset_id, r.bucket_ts DESC
           ) latest_confirmed
         )
         DELETE FROM rounds r WHERE NOT EXISTS (
           SELECT 1 FROM keep_rounds k WHERE k.id = r.id
         )`,
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async markBatchIntentState(
    intentKeys: readonly string[],
    state: PublishIntent["state"],
    error?: string,
  ): Promise<void> {
    if (intentKeys.length === 0) return;
    const { rowCount } = await this.pool.query(
      `UPDATE publish_intents SET state = $2, last_error = $3,
        attempts = CASE WHEN $2 = 'EXPIRED' THEN attempts + 1 ELSE attempts END,
        next_attempt_at = CASE WHEN $2 = 'EXPIRED'
          THEN NOW() + LEAST(INTERVAL '5 minutes', INTERVAL '5 seconds' * POWER(2, attempts + 1))
          ELSE next_attempt_at END,
        updated_at = NOW() WHERE intent_key = ANY($1::text[])`,
      [intentKeys, state, error?.slice(0, 1000) ?? null],
    );
    if (rowCount !== intentKeys.length) {
      throw new Error(`Expected to update ${intentKeys.length} batch intents, updated ${rowCount ?? 0}`);
    }
  }

  async markIntentState(intentKey: string, state: PublishIntent["state"], error?: string): Promise<void> {
    await this.pool.query(
      `UPDATE publish_intents SET state = $2, last_error = $3,
        attempts = CASE WHEN $2 = 'EXPIRED' THEN attempts + 1 ELSE attempts END,
        next_attempt_at = CASE WHEN $2 = 'EXPIRED'
          THEN NOW() + LEAST(INTERVAL '5 minutes', INTERVAL '5 seconds' * POWER(2, attempts + 1))
          ELSE next_attempt_at END,
        updated_at = NOW() WHERE intent_key = $1`,
      [intentKey, state, error?.slice(0, 1000) ?? null],
    );
  }

  async saveContractEpoch(epoch: {
    network: string;
    contractId: string;
    wasmHash: string;
    strategy: string;
    changeType: string;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO contract_epochs (network, contract_id, wasm_hash, strategy, change_type)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (network, contract_id, wasm_hash) DO NOTHING`,
      [epoch.network, epoch.contractId, epoch.wasmHash, epoch.strategy, epoch.changeType],
    );
  }

  async getLatestPrices(): Promise<unknown[]> {
    const { rows } = await this.pool.query(
      `SELECT DISTINCT ON (i.asset_id) i.asset_id, i.price::text AS price,
         i.bucket_ts AS timestamp, i.source_observed_at, r.source_count, r.flags
       FROM publish_intents i JOIN rounds r ON r.asset_id = i.asset_id AND r.bucket_ts = i.bucket_ts
       WHERE i.state = 'CONFIRMED' ORDER BY i.asset_id, i.bucket_ts DESC`,
    );
    return rows;
  }

  async getCandidatePrices(): Promise<unknown[]> {
    const { rows } = await this.pool.query(
      `SELECT DISTINCT ON (asset_id) asset_id, bucket_ts, decision, reason,
         source_count, aggregate_price::text AS price, flags
       FROM rounds ORDER BY asset_id, bucket_ts DESC`,
    );
    return rows;
  }

  async getHistory(assetId: string, from: number, to: number, limit: number): Promise<unknown[]> {
    const { rows } = await this.pool.query(
      `SELECT r.asset_id, r.bucket_ts AS timestamp, r.source_observed_at, r.decision, r.reason,
         r.source_count, r.aggregate_price::text AS price, r.flags, i.state AS publish_state, i.tx_hash
       FROM rounds r LEFT JOIN publish_intents i ON i.asset_id = r.asset_id AND i.bucket_ts = r.bucket_ts
       WHERE r.asset_id = $1 AND r.bucket_ts BETWEEN $2 AND $3
       ORDER BY r.bucket_ts DESC LIMIT $4`,
      [assetId, from, to, limit],
    );
    return rows;
  }

  async getProviderHealth(providers: readonly ProviderAdapter[]): Promise<ProviderHealth[]> {
    const { rows } = await this.pool.query<{
      provider_id: string;
      last_success_at: Date | null;
      consecutive_failures: number;
      last_error: string | null;
    }>("SELECT provider_id, last_success_at, consecutive_failures, last_error FROM provider_health");
    const byId = new Map(rows.map((row) => [row.provider_id, row]));
    return providers.map((provider) => {
      const row = byId.get(provider.id);
      return {
        id: provider.id,
        status: row && row.consecutive_failures === 0 ? "healthy" : "degraded",
        lastSuccessAt: row?.last_success_at ? Math.floor(row.last_success_at.getTime() / 1000) : null,
        consecutiveFailures: row?.consecutive_failures ?? 0,
        lastError: row?.last_error ?? null,
      };
    });
  }

  async getLatestPublishAt(): Promise<number | null> {
    const { rows } = await this.pool.query<{ created_at: Date }>(
      "SELECT MAX(updated_at) AS created_at FROM publish_intents WHERE state = 'CONFIRMED'",
    );
    const at = rows[0]?.created_at;
    return at ? Math.floor(at.getTime() / 1000) : null;
  }
}
