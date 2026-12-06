import Fastify, { type FastifyInstance } from "fastify";
import type { ArtifactWatcher } from "./artifacts.js";
import type { Database } from "./db.js";
import type { ServiceMetrics } from "./metrics.js";
import type { OraclePublisher } from "./publisher.js";
import type { ServiceState } from "./state.js";
import type { AssetConfig, ProviderAdapter } from "./types.js";

// Cache on-chain prices briefly to avoid a chain read on every /prices request.
const PRICE_CACHE_SEC = 15;

interface ApiDependencies {
  database: Database;
  assets: readonly AssetConfig[];
  providers: readonly ProviderAdapter[];
  publisher: OraclePublisher;
  artifacts: ArtifactWatcher;
  metrics: ServiceMetrics;
  state: ServiceState;
}

export function createApi(dependencies: ApiDependencies): FastifyInstance {
  const app = Fastify({ logger: true });

  let cachedPrices: { data: unknown; expiresAt: number } | null = null;

  app.get("/prices", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    if (!cachedPrices || nowSec >= cachedPrices.expiresAt) {
      try {
        const onChain = await dependencies.publisher.readLatestPrices(
          dependencies.artifacts.state,
          dependencies.assets.map((a) => a.id),
        );
        cachedPrices = {
          data: [...onChain.entries()].map(([id, v]) => ({ assetId: id, ...v })),
          expiresAt: nowSec + PRICE_CACHE_SEC,
        };
      } catch {
        cachedPrices = null;
      }
    }
    const latest = dependencies.state.getLatestDecisionPerAsset();
    const candidates = [...latest.entries()].map(([id, d]) => ({
      assetId: id,
      bucketTs: d.bucketTs,
      decision: d.decision,
      reason: d.reason,
      sourceCount: d.sourceCount,
      price: d.price,
      flags: d.flags,
    }));
    return {
      published: cachedPrices?.data ?? [],
      candidates,
    };
  });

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

  app.get<{ Querystring: { asset?: string; limit?: string } }>(
    "/history",
    async (request, reply) => {
      const asset = request.query.asset?.toUpperCase();
      if (!asset || !dependencies.assets.some((item) => item.id === asset)) {
        return reply.code(400).send({ error: "asset must be one of the configured asset IDs" });
      }
      const limit = request.query.limit === undefined ? 100 : Number(request.query.limit);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
        return reply.code(400).send({ error: "limit must be 1..1000" });
      }
      // History is in-memory only; coverage begins at process start.
      const all = dependencies.state
        .getRecentDecisions()
        .filter((d) => d.assetId === asset)
        .slice(-limit);
      return {
        asset,
        coverage: "recent rounds since process start",
        history: all,
      };
    },
  );

  app.get("/health", async (_request, reply) => {
    const watcherInfo = dependencies.artifacts.healthInfo();
    const contract = dependencies.artifacts.state;
    const epoch = await dependencies.database.getLatestEpoch();
    const providerIds = dependencies.providers.map((p) => p.id);
    const providerHealth = providerIds.map((id) => {
      const h = dependencies.state.getProviderHealth(id);
      return { id, ...h, status: h.consecutiveFailures === 0 ? "healthy" : "degraded" };
    });
    const isHealthy = dependencies.publisher.assetsRegistered && providerHealth.every((p) => p.status === "healthy");

    // Age of the last confirmed publish: check the most recent CONFIRMED epoch timestamp.
    const lastPublishAge = epoch ? null : null; // best-effort; we don't store it in this schema

    return reply.code(isHealthy ? 200 : 503).send({
      status: isHealthy ? "healthy" : "degraded",
      network: "testnet",
      contract: {
        contractId: contract.contractId,
        wasmHash: contract.wasmHash,
        contractVersion: epoch?.contractVersion ?? null,
      },
      assetRegistrationReady: dependencies.publisher.assetsRegistered,
      artifactWatcher: {
        lastReloadAt: watcherInfo.lastReloadAt,
        parseFailures: watcherInfo.parseFailures,
      },
      providers: providerHealth,
    });
  });

  app.get("/providers", async () => {
    return {
      providers: dependencies.providers.map((p) => {
        const h = dependencies.state.getProviderHealth(p.id);
        return { id: p.id, ...h, status: h.consecutiveFailures === 0 ? "healthy" : "degraded" };
      }),
    };
  });

  app.get("/metrics", async (_request, reply) => {
    reply.type("text/plain; version=0.0.4; charset=utf-8");
    return dependencies.metrics.render();
  });

  return app;
}
