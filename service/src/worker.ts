import type { ArtifactWatcher } from "./artifacts.js";
import type { AppConfig } from "./config.js";
import type { Database } from "./db.js";
import { decideRound } from "./engine.js";
import type { ServiceMetrics } from "./metrics.js";
import type { OraclePublisher, PendingIntent } from "./publisher.js";
import { fetchProviderWithRetries } from "./provider-retry.js";
import type { ServiceState } from "./state.js";
import type { AssetConfig, ProviderAdapter } from "./types.js";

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
    private readonly state: ServiceState,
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
          await this.runRound(bucket);
          this.lastRoundBucket = bucket;
        }
        await this.publishPending();
      });
      if (!lock.locked) console.info("Another service instance owns the publisher lock; skipping this cycle");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error) || "unknown error";
      console.error(`Oracle worker cycle failed: ${message}`);
    } finally {
      this.scheduleNext();
    }
  }

  private async runRound(bucketTs: number): Promise<void> {
    const nowSec = Math.floor(Date.now() / 1000);

    // Clear observations from the previous round; keep holds.
    this.state.clearRound();

    await Promise.all(this.providers.map(async (provider) => {
      const requestedAssets = this.assets
        .filter((asset) => provider.supports.includes(asset.id))
        .filter((asset) => !this.state.hasPoint(asset.id, provider.id))
        .map((asset) => asset.id);

      if (requestedAssets.length === 0) return;

      await fetchProviderWithRetries(
        provider,
        requestedAssets,
        this.config.MAX_PROVIDER_TIMEOUT_MS,
        async (result) => {
          for (const point of result.points) {
            this.state.recordPoint(point);
            this.state.recordProviderSuccess(provider.id);
          }
          for (const error of result.errors) {
            this.state.recordError(error, provider.id);
            this.state.recordProviderFailure(provider.id, error.message);
            this.metrics.providerFailures += 1;
            console.error(`${provider.id} ${error.assetId}: ${error.code}: ${error.message}`);
          }
        },
      );
    }));

    // Fetch last published prices from chain in one call.
    let onChainPrices: Map<string, { price: string; timestamp: number }>;
    try {
      onChainPrices = await this.publisher.readLatestPrices(
        this.artifacts.state,
        this.assets.map((a) => a.id),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown chain read failure";
      console.error(`Failed to read on-chain prices: ${message}`);
      onChainPrices = new Map();
    }

    const intents: PendingIntent[] = [];
    for (const asset of this.assets) {
      const lastPublished = onChainPrices.get(asset.id)?.price ?? null;
      const previousHold = this.state.getPreviousHold(asset.id);
      const decision = decideRound(
        asset,
        this.state.getPoints(asset.id),
        bucketTs,
        nowSec,
        lastPublished,
        previousHold,
        this.config.ROUND_INTERVAL_SEC,
      );
      this.state.recordDecision(decision);
      console.info(`${decision.decision} ${asset.id} @ ${bucketTs}: ${decision.reason ?? decision.price ?? "no price"}`);

      if (decision.decision === "PUBLISH" && decision.price !== null) {
        const intentKey = `${asset.id}:${bucketTs}`;
        // In-memory idempotency: skip if we already queued this key this run.
        if (decision.sourceObservedAt !== null && this.state.markIntentSeen(intentKey)) {
          intents.push({
            intentKey,
            assetId: asset.id,
            bucketTs,
            sourceObservedAt: decision.sourceObservedAt,
            price: decision.price,
          });
        }
      }
    }
    this.metrics.recordRound(this.assets.map((a) => this.state.getLatestDecisionPerAsset().get(a.id)).filter(Boolean) as Parameters<ServiceMetrics["recordRound"]>[0]);

    if (intents.length > 0) {
      this.pendingIntents = intents;
    }
  }

  private pendingIntents: PendingIntent[] = [];

  private async publishPending(): Promise<void> {
    if (!this.publisher.assetsRegistered) return;
    const intents = this.pendingIntents;
    if (intents.length === 0) return;

    const nowSec = Math.floor(Date.now() / 1000);
    const eligible = intents.filter((intent) => {
      const asset = this.assets.find((a) => a.id === intent.assetId);
      if (!asset) return false;
      if (nowSec - intent.sourceObservedAt > asset.maxAgeSec) {
        console.warn(`Skipped stale publish intent ${intent.intentKey}`);
        return false;
      }
      return true;
    });

    if (eligible.length === 0) {
      this.pendingIntents = [];
      return;
    }

    try {
      await this.publisher.submitBatch(this.artifacts.state, eligible, this.state);
      this.pendingIntents = [];
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown batch submission error";
      console.error(`Could not publish price batch: ${message}`);
      this.metrics.recordPublishError();
    }
  }
}
