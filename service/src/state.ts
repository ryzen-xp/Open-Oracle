/**
 * In-memory service state.
 *
 * Everything here is re-fetchable or safe to lose across a restart:
 *  - Provider observations for the current round
 *  - Provider error counters and health
 *  - Recent round decisions (ring buffer, bounded)
 *  - Current-round HOLD state per asset
 *  - Pending intent keys for idempotency within a round
 *
 * Nothing here is durable — crash and restart costs one extra confirmation
 * round (the safe direction).
 */

import type { PricePoint, ProviderError, RoundDecision } from "./types.js";

/** Per-provider health tracked in memory. */
export interface ProviderHealthRecord {
  lastSuccessAt: number | null;
  consecutiveFailures: number;
  lastError: string | null;
}

const RING_BUFFER_SIZE = 200; // recent round decisions retained per process

export class ServiceState {
  /** Current-round observations: assetId -> providerId -> PricePoint */
  private readonly observations = new Map<string, Map<string, PricePoint>>();
  /** Current-round errors: assetId -> providerId -> ProviderError */
  private readonly errors = new Map<string, Map<string, ProviderError>>();
  /** Provider health counters */
  private readonly providerHealth = new Map<string, ProviderHealthRecord>();
  /** Recent round decisions, oldest first */
  private readonly recentDecisions: RoundDecision[] = [];
  /** HOLD decisions pending confirmation: assetId -> { bucketTs, price } */
  private readonly holds = new Map<string, { bucketTs: number; price: string }>();
  /** Intent keys seen in this process lifetime (idempotency) */
  private readonly seenIntents = new Set<string>();

  // ── observations ────────────────────────────────────────────────────────

  recordPoint(point: PricePoint): void {
    let byProvider = this.observations.get(point.assetId);
    if (!byProvider) {
      byProvider = new Map();
      this.observations.set(point.assetId, byProvider);
    }
    // Later observations from the same provider overwrite earlier ones.
    byProvider.set(point.providerId, point);
  }

  recordError(error: ProviderError, providerId: string): void {
    let byProvider = this.errors.get(error.assetId);
    if (!byProvider) {
      byProvider = new Map();
      this.errors.set(error.assetId, byProvider);
    }
    byProvider.set(providerId, error);
  }

  getPoints(assetId: string): PricePoint[] {
    return [...(this.observations.get(assetId)?.values() ?? [])];
  }

  hasPoint(assetId: string, providerId: string): boolean {
    return this.observations.get(assetId)?.has(providerId) ?? false;
  }

  clearRound(): void {
    this.observations.clear();
    this.errors.clear();
  }

  // ── provider health ──────────────────────────────────────────────────────

  recordProviderSuccess(providerId: string): void {
    this.providerHealth.set(providerId, {
      lastSuccessAt: Math.floor(Date.now() / 1000),
      consecutiveFailures: 0,
      lastError: null,
    });
  }

  recordProviderFailure(providerId: string, message: string): void {
    const existing = this.providerHealth.get(providerId);
    this.providerHealth.set(providerId, {
      lastSuccessAt: existing?.lastSuccessAt ?? null,
      consecutiveFailures: (existing?.consecutiveFailures ?? 0) + 1,
      lastError: message.slice(0, 500),
    });
  }

  getProviderHealth(providerId: string): ProviderHealthRecord {
    return this.providerHealth.get(providerId) ?? {
      lastSuccessAt: null,
      consecutiveFailures: 0,
      lastError: null,
    };
  }

  // ── round decisions ──────────────────────────────────────────────────────

  recordDecision(decision: RoundDecision): void {
    this.recentDecisions.push(decision);
    if (this.recentDecisions.length > RING_BUFFER_SIZE) {
      this.recentDecisions.shift();
    }
    if (decision.decision === "HOLD" && decision.price !== null) {
      this.holds.set(decision.assetId, { bucketTs: decision.bucketTs, price: decision.price });
    } else if (decision.decision === "PUBLISH") {
      this.holds.delete(decision.assetId);
    }
  }

  getRecentDecisions(): readonly RoundDecision[] {
    return this.recentDecisions;
  }

  getLatestDecisionPerAsset(): Map<string, RoundDecision> {
    const out = new Map<string, RoundDecision>();
    for (const d of this.recentDecisions) {
      out.set(d.assetId, d); // later decisions overwrite earlier ones
    }
    return out;
  }

  getPreviousHold(assetId: string): { bucketTs: number; price: string } | null {
    return this.holds.get(assetId) ?? null;
  }

  // ── intent idempotency ───────────────────────────────────────────────────

  markIntentSeen(intentKey: string): boolean {
    if (this.seenIntents.has(intentKey)) return false;
    this.seenIntents.add(intentKey);
    return true;
  }
}
