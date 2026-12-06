import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Pool } = pg;
const LOCK_ID = 0x4f524143;
// Keep at most this many CONFIRMED/FAILED rows; older ones are pruned.
const MAX_FINISHED_ROWS = 50;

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

export interface InFlightBatch {
  batchId: string;
  bucketTs: number;
  txHash: string;
  txXdr: string;
  intentKeys: string[];
  state: "SUBMITTED" | "CONFIRMED" | "FAILED";
  attempts: number;
  lastError: string | null;
}

export class Database {
  readonly pool: pg.Pool;
  private lockClient: pg.PoolClient | null = null;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString, max: 10 });
  }

  async initialize(): Promise<void> {
    const schema = await readSchema();
    await this.pool.query(schema);
    // Idempotent migrations for columns added after the initial deploy.
    await this.pool.query(
      "ALTER TABLE contract_epochs ADD COLUMN IF NOT EXISTS contract_version INTEGER",
    );
  }

  async close(): Promise<void> {
    if (this.lockClient) {
      try { await this.lockClient.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]); } catch { /* best-effort */ }
      this.lockClient.release();
      this.lockClient = null;
    }
    await this.pool.end();
  }

  /**
   * Try to acquire the process-level advisory lock.
   * We hold one dedicated connection for the lock for the entire process
   * lifetime — pg advisory locks are session-scoped, so releasing the
   * connection back to the pool would silently drop the lock.
   */
  async withPublisherLock<T>(work: () => Promise<T>): Promise<{ locked: boolean; value?: T }> {
    // Acquire the dedicated lock connection once and keep it forever.
    if (!this.lockClient) {
      const client = await this.pool.connect();
      const { rows } = await client.query<{ locked: boolean }>(
        "SELECT pg_try_advisory_lock($1) AS locked",
        [LOCK_ID],
      );
      if (!rows[0]?.locked) {
        client.release();
        return { locked: false };
      }
      this.lockClient = client;
    }

    // We already hold the lock on this connection.
    return { locked: true, value: await work() };
  }

  // ── in_flight_batch ──────────────────────────────────────────────────────

  async persistBatch(batch: Omit<InFlightBatch, "state" | "attempts" | "lastError">): Promise<void> {
    await this.pool.query(
      `INSERT INTO in_flight_batch
         (batch_id, bucket_ts, tx_hash, tx_xdr, intent_keys, state)
       VALUES ($1, $2, $3, $4, $5::jsonb, 'SUBMITTED')
       ON CONFLICT (batch_id) DO UPDATE
         SET tx_hash = EXCLUDED.tx_hash, tx_xdr = EXCLUDED.tx_xdr,
             state = 'SUBMITTED', attempts = in_flight_batch.attempts + 1,
             updated_at = NOW()`,
      [batch.batchId, batch.bucketTs, batch.txHash, batch.txXdr, JSON.stringify(batch.intentKeys)],
    );
  }

  async getSubmittedBatches(): Promise<InFlightBatch[]> {
    const { rows } = await this.pool.query<{
      batch_id: string;
      bucket_ts: string;
      tx_hash: string;
      tx_xdr: string;
      intent_keys: string[];
      state: InFlightBatch["state"];
      attempts: number;
      last_error: string | null;
    }>("SELECT * FROM in_flight_batch WHERE state = 'SUBMITTED' ORDER BY created_at ASC");
    return rows.map((row) => ({
      batchId: row.batch_id,
      bucketTs: Number(row.bucket_ts),
      txHash: row.tx_hash,
      txXdr: row.tx_xdr,
      intentKeys: row.intent_keys,
      state: row.state,
      attempts: row.attempts,
      lastError: row.last_error,
    }));
  }

  async confirmBatch(batchId: string): Promise<void> {
    await this.pool.query(
      "UPDATE in_flight_batch SET state = 'CONFIRMED', updated_at = NOW() WHERE batch_id = $1",
      [batchId],
    );
    await this.pruneFinished();
  }

  async failBatch(batchId: string, error: string): Promise<void> {
    await this.pool.query(
      "UPDATE in_flight_batch SET state = 'FAILED', last_error = $2, updated_at = NOW() WHERE batch_id = $1",
      [batchId, error.slice(0, 1000)],
    );
    await this.pruneFinished();
  }

  private async pruneFinished(): Promise<void> {
    await this.pool.query(
      `DELETE FROM in_flight_batch
       WHERE state IN ('CONFIRMED', 'FAILED')
         AND batch_id NOT IN (
           SELECT batch_id FROM in_flight_batch
           WHERE state IN ('CONFIRMED', 'FAILED')
           ORDER BY updated_at DESC LIMIT $1
         )`,
      [MAX_FINISHED_ROWS],
    );
  }

  // ── contract_epochs ──────────────────────────────────────────────────────

  async saveContractEpoch(epoch: {
    network: string;
    contractId: string;
    wasmHash: string;
    contractVersion: number | null;
    strategy: string;
    changeType: string;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO contract_epochs
         (network, contract_id, wasm_hash, contract_version, strategy, change_type)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (network, contract_id, wasm_hash) DO NOTHING`,
      [epoch.network, epoch.contractId, epoch.wasmHash, epoch.contractVersion, epoch.strategy, epoch.changeType],
    );
  }

  async getLatestEpoch(): Promise<{ contractId: string; wasmHash: string; contractVersion: number | null } | null> {
    const { rows } = await this.pool.query<{
      contract_id: string;
      wasm_hash: string;
      contract_version: number | null;
    }>(
      "SELECT contract_id, wasm_hash, contract_version FROM contract_epochs ORDER BY first_seen_at DESC LIMIT 1",
    );
    const row = rows[0];
    if (!row) return null;
    return { contractId: row.contract_id, wasmHash: row.wasm_hash, contractVersion: row.contract_version };
  }
}
