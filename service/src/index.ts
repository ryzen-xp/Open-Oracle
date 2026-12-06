import "dotenv/config";
import { ArtifactWatcher } from "./artifacts.js";
import { createApi } from "./api.js";
import { loadAssets } from "./assets.js";
import { loadConfig } from "./config.js";
import { Database } from "./db.js";
import { ServiceMetrics } from "./metrics.js";
import { createProviders } from "./providers.js";
import { OraclePublisher } from "./publisher.js";
import { EnvKeySigner } from "./signer.js";
import { ServiceState } from "./state.js";
import { OracleWorker } from "./worker.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const assets = await loadAssets(config.ASSETS_CONFIG_PATH);
  const database = new Database(config.DATABASE_URL);
  const metrics = new ServiceMetrics();
  const state = new ServiceState();
  const providers = createProviders(config, assets);

  const publisherSigner = new EnvKeySigner(config.PUBLISHER_SECRET_KEY);
  const adminSigner = config.ADMIN_SECRET_KEY ? new EnvKeySigner(config.ADMIN_SECRET_KEY) : null;

  const publisher = new OraclePublisher(config, database, assets, metrics, publisherSigner, adminSigner);

  let artifacts: ArtifactWatcher | null = null;
  let api: ReturnType<typeof createApi> | null = null;
  let worker: OracleWorker | null = null;
  let shuttingDown = false;

  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    await worker?.stop();
    await artifacts?.close();
    if (api) await api.close();
    await database.close();
  };

  try {
    await database.initialize();

    artifacts = await ArtifactWatcher.create(
      config.CAATINGA_ARTIFACTS_PATH,
      async (artifact, change, contractVersion) => {
        await database.saveContractEpoch({
          network: artifact.network,
          contractId: artifact.contractId,
          wasmHash: artifact.wasmHash,
          contractVersion: contractVersion ?? null,
          strategy: contractVersion !== null ? `v${contractVersion}` : "unknown",
          changeType: change,
        });
        await publisher.ensureAssets(artifact);
      },
      metrics,
    );

    // Initial epoch on startup.
    let initialVersion: number | null = null;
    try {
      const { version } = await publisher.verifyContract(artifacts.state);
      initialVersion = version;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown";
      console.warn(`Could not probe contract version on startup: ${message}`);
    }

    await database.saveContractEpoch({
      network: artifacts.state.network,
      contractId: artifacts.state.contractId,
      wasmHash: artifacts.state.wasmHash,
      contractVersion: initialVersion,
      strategy: initialVersion !== null ? `v${initialVersion}` : "unknown",
      changeType: "initial",
    });

    await publisher.ensureAssets(artifacts.state);

    api = createApi({ database, assets, providers, publisher, artifacts, metrics, state });
    await api.listen({ host: config.HOST, port: config.PORT });

    artifacts.start();
    worker = new OracleWorker(config, database, assets, providers, publisher, artifacts, metrics, state);
    worker.start();

    console.info(`Open-Oracle service listening on ${config.HOST}:${config.PORT} (testnet)`);
  } catch (error) {
    await shutdown();
    throw error;
  }

  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown startup error";
  console.error(`Open-Oracle service failed to start: ${message}`);
  process.exitCode = 1;
});
