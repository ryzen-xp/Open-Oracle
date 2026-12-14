import type { AssetConfig, PricePoint, RoundDecision } from "./types.js";
import {
  decimalToScaled,
  median,
  scaledToDecimal,
  withinDeviation,
  withinRoundChange,
} from "./price-math.js";

const SCALE = 14;
const FUTURE_TOLERANCE_SEC = 60;

export function decideRound(
  asset: AssetConfig,
  points: readonly PricePoint[],
  bucketTs: number,
  nowSec: number,
  lastPublished: string | null,
  previousHold: { bucketTs: number; price: string } | null,
  roundIntervalSec: number,
): RoundDecision {
  const valid = points.flatMap((point) => {
    const age = nowSec - point.observedAt;
    if (age < -FUTURE_TOLERANCE_SEC || age > asset.maxAgeSec) return [];
    try {
      return [{ point, scaled: decimalToScaled(point.price, SCALE) }];
    } catch {
      return [];
    }
  });
  const initialMedian = median(valid.map(({ scaled }) => scaled));
  const accepted = initialMedian === null
    ? []
    : valid.filter(({ scaled }) => withinDeviation(scaled, initialMedian, asset.maxDeviationPct));
  const aggregate = median(accepted.map(({ scaled }) => scaled));
  const price = aggregate === null ? null : scaledToDecimal(aggregate, SCALE);
  const sourceObservedAt = accepted.length > 0
    ? Math.min(...accepted.map(({ point }) => point.observedAt))
    : null;
  const flags: string[] = [];
  if (accepted.length === 1) flags.push("single_source");

  if (accepted.length < asset.minSources || aggregate === null) {
    return {
      assetId: asset.id,
      bucketTs,
      sourceObservedAt,
      decision: "SKIP",
      reason: valid.length < asset.minSources ? "insufficient_sources" : "sources_disagree",
      sourceCount: accepted.length,
      price,
      flags,
    };
  }

  if (lastPublished !== null) {
    const last = decimalToScaled(lastPublished, SCALE);
    if (!withinRoundChange(aggregate, last, asset.maxRoundChangePct)) {
      const confirmedByNextRound = previousHold !== null
        && previousHold.bucketTs + roundIntervalSec === bucketTs
        && withinDeviation(aggregate, decimalToScaled(previousHold.price, SCALE), asset.maxDeviationPct);
      if (!confirmedByNextRound) {
        return {
          assetId: asset.id,
          bucketTs,
          sourceObservedAt,
          decision: "HOLD",
          reason: "price_change_confirmation_required",
          sourceCount: accepted.length,
          price,
          flags,
        };
      }
    }
  }

  return {
    assetId: asset.id,
    bucketTs,
    sourceObservedAt,
    decision: "PUBLISH",
    reason: null,
    sourceCount: accepted.length,
    price,
    flags,
  };
}
