import Fastify, { type FastifyInstance } from "fastify";
import type { ArtifactWatcher } from "./artifacts.js";
import type { Database } from "./db.js";
import type { ServiceMetrics } from "./metrics.js";
import type { OraclePublisher } from "./publisher.js";
import type { AssetConfig, ProviderAdapter } from "./types.js";

interface ApiDependencies {
  database: Database;
  assets: readonly AssetConfig[];
  providers: readonly ProviderAdapter[];
  publisher: OraclePublisher;
  artifacts: ArtifactWatcher;
  metrics: ServiceMetrics;
}

export function createApi(dependencies: ApiDependencies): FastifyInstance {
  const app = Fastify({ logger: true });

  app.get("/prices", async () => ({
    published: await dependencies.database.getLatestPrices(),
    candidates: await dependencies.database.getCandidatePrices(),
  }));

  app.get("/assets", async () => ({
    assets: dependencies.assets.map(({ id, name, assetClass, minSources, maxAgeSec, sources }) => ({
      id,
      name,
      assetClass,
      minSources,
      maxAgeSec,
      providers: sources.map((source) => source.provider),
    })),
  }));

  app.get<{ Querystring: { asset?: string; from?: string; to?: string; limit?: string } }>(
    "/history",
    async (request, reply) => {
      const asset = request.query.asset?.toUpperCase();
      if (!asset || !dependencies.assets.some((item) => item.id === asset)) {
        return reply.code(400).send({ error: "asset must be one of the configured asset IDs" });
      }
      const from = request.query.from === undefined ? 0 : Number(request.query.from);
      const to = request.query.to === undefined ? Math.floor(Date.now() / 1000) : Number(request.query.to);
      const limit = request.query.limit === undefined ? 100 : Number(request.query.limit);
      if (![from, to, limit].every(Number.isSafeInteger) || from < 0 || to < from || limit < 1 || limit > 1000) {
        return reply.code(400).send({ error: "from/to must be ordered Unix seconds and limit must be 1..1000" });
      }
      return { asset, history: await dependencies.database.getHistory(asset, from, to, limit) };
    },
  );

  app.get("/health", async (_request, reply) => {
    await dependencies.database.pool.query("SELECT 1");
    const providers = await dependencies.database.getProviderHealth(dependencies.providers);
    const contract = dependencies.artifacts.state;
    const isHealthy = dependencies.publisher.assetsRegistered && providers.every((provider) => provider.status === "healthy");
    return reply.code(isHealthy ? 200 : 503).send({
      status: isHealthy ? "healthy" : "degraded",
      network: "testnet",
      contractId: contract.contractId,
      wasmHash: contract.wasmHash,
      lastPublishAt: await dependencies.database.getLatestPublishAt(),
      assetRegistrationReady: dependencies.publisher.assetsRegistered,
      providers,
      artifactWatcher: "active",
    });
  });

  app.get("/providers", async () => ({
    providers: await dependencies.database.getProviderHealth(dependencies.providers),
  }));

  app.get("/metrics", async (_request, reply) => {
    reply.type("text/plain; version=0.0.4; charset=utf-8");
    return dependencies.metrics.render();
  });

  return app;
}
