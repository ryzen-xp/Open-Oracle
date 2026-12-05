import type { ArtifactWatcher } from "./artifacts.js";
import type { AppConfig } from "./config.js";
import { Database } from "./db.js";
import { decideRound } from "./engine.js";
import { ServiceMetrics } from "./metrics.js";
import type { OraclePublisher } from "./publisher.js";
import { fetchProviderWithRetries } from "./provider-retry.js";
import type { AssetConfig, ProviderAdapter, PricePoint } from "./types.js";

export class OracleWorker {
  private timer: NodeJS.Timeout | null = null;
  private activeCycle: Promise<void> | null = null;
  private stopped = true;
  private lastRoundBucket = -1;

  constructor(
    private readonly config: AppConfig,
    private readonly database: Database,
    private readonly assets: readonly AssetConfig[],
    private readonly providers: readonly ProviderAdapter[],
    private readonly publisher: OraclePublisher,
    private readonly artifacts: ArtifactWatcher,
    private readonly metrics: ServiceMetrics,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.launchCycle();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.activeCycle;
  }

  private scheduleNext(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.launchCycle();
    }, 10_000);
  }

  private launchCycle(): void {
    if (this.activeCycle) return;
    const cycle = this.runCycle();
    this.activeCycle = cycle;
    void cycle.then(() => {
      if (this.activeCycle === cycle) this.activeCycle = null;
    });
  }

  private async runCycle(): Promise<void> {
    try {
      const lock = await this.database.withPublisherLock(async () => {
        await this.publisher.reconcileSubmitted();
        const bucket = Math.floor(Date.now() / 1000 / this.config.ROUND_INTERVAL_SEC) * this.config.ROUND_INTERVAL_SEC;
        if (bucket > this.lastRoundBucket) {
          await this.runRound();
          this.lastRoundBucket = bucket;
        }
        await this.publisher.publishPending(this.artifacts.state);
      });
      if (!lock.locked) console.info("Another service instance owns the publisher lock; skipping this cycle");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown round failure";
      console.error(`Oracle worker cycle failed: ${message}`);
    } finally {
      this.scheduleNext();
    }
  }

  private async runRound(): Promise<void> {
    const nowSec = Math.floor(Date.now() / 1000);
    const interval = this.config.ROUND_INTERVAL_SEC;
    const bucketTs = Math.floor(nowSec / interval) * interval;
    const assetIds = this.assets.map((asset) => asset.id);
    const pointsByAsset = new Map<string, PricePoint[]>(
      assetIds.map((assetId) => [assetId, []]),
    );

    await Promise.all(this.providers.map(async (provider) => {
      const savedObservations = await this.database.getProviderObservations(provider.id, bucketTs);
      for (const point of savedObservations) pointsByAsset.get(point.assetId)?.push(point);
      const observedAssets = new Set(savedObservations.map((point) => point.assetId));
      const requestedAssets = assetIds.filter(
        (assetId) => provider.supports.includes(assetId) && !observedAssets.has(assetId),
      );
      if (requestedAssets.length === 0) return;

      await fetchProviderWithRetries(
        provider,
        requestedAssets,
        this.config.MAX_PROVIDER_TIMEOUT_MS,
        async (result) => {
          await this.database.recordProviderResult(provider, result, bucketTs);
          for (const point of result.points) pointsByAsset.get(point.assetId)?.push(point);
          if (result.errors.length > 0) {
            this.metrics.providerFailures += result.errors.length;
            for (const error of result.errors) {
              console.error(`${provider.id} ${error.assetId}: ${error.code}: ${error.message}`);
            }
          }
        },
      );
    }));

    const decisions = [];
    for (const asset of this.assets) {
      const [lastPublished, previousHold] = await Promise.all([
        this.database.getPreviousPublished(asset.id),
        this.database.getPreviousHold(asset.id),
      ]);
      const decision = decideRound(
        asset,
        pointsByAsset.get(asset.id) ?? [],
        bucketTs,
        nowSec,
        lastPublished,
        previousHold,
      );
      await this.database.saveRound(decision);
      decisions.push(decision);
      console.info(`${decision.decision} ${asset.id} @ ${bucketTs}: ${decision.reason ?? decision.price ?? "no price"}`);
    }
    this.metrics.recordRound(decisions);
  }
}
