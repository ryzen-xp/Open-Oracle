import assert from "node:assert/strict";
import test from "node:test";
import { loadAssets, parseAssets } from "./assets.js";
import { decideRound } from "./engine.js";
import { decimalToScaled, median, scaledToDecimal, withinDeviation } from "./price-math.js";
import { decimalFromJsonNumber } from "./providers.js";
import type { PricePoint } from "./types.js";

const [ASSET] = parseAssets({
  assets: [{
    id: "USDY",
    name: "Ondo US Dollar Yield",
    assetClass: "rwa",
    minSources: 2,
    maxAgeSec: 900,
    maxDeviationPct: "2",
    maxRoundChangePct: "5",
    sources: [
      { provider: "coingecko", coinId: "ondo-us-dollar-yield" },
      { provider: "defillama", coin: "ethereum:0x96f6ef951840721adbf46ac996b59e0235cb985c" },
    ],
  }],
});

function point(providerId: string, price: string, observedAt = 599): PricePoint {
  return { assetId: "USDY", providerId, price, observedAt, fetchedAt: 600 };
}

test("asset registry covers at least 20 RWA markets with independent source mappings", async () => {
  const assets = await loadAssets("./service/config/assets.json");
  assert.ok(assets.length >= 20);
  assert.ok(assets.some((asset) => asset.id === "XAUM"));
  assert.ok(assets.some((asset) => asset.id === "SPYX"));
  assert.ok(assets.some((asset) => asset.id === "QQQX"));
  assert.ok(assets.some((asset) => asset.id === "AAPLX"));
  assert.ok(assets.some((asset) => asset.id === "TSLAX"));
  // Every asset must have at least as many source mappings as its minSources.
  assert.ok(assets.every((asset) => asset.sources.length >= asset.minSources));
});

test("decimal conversion uses exact bigint arithmetic and rounds half up", () => {
  assert.equal(decimalToScaled("12.345", 2), 1235n);
  assert.equal(scaledToDecimal(1235n, 2), "12.35");
  assert.throws(() => decimalToScaled("1e-8", 14));
  assert.throws(() => decimalToScaled("0", 14));
});

test("JSON numeric prices are converted without floating-point arithmetic", () => {
  assert.equal(decimalFromJsonNumber("1.2345678901234567"), "1.2345678901234567");
  assert.equal(decimalFromJsonNumber("1.23e-6"), "0.00000123");
  assert.equal(decimalFromJsonNumber("7e3"), "7000");
});

test("asset registry rejects duplicate source identities and insufficient source mappings", () => {
  const invalidAsset = {
    id: "USDY",
    name: "Ondo US Dollar Yield",
    assetClass: "rwa",
    minSources: 2,
    maxAgeSec: 900,
    maxDeviationPct: "2",
    maxRoundChangePct: "5",
    sources: [{ provider: "coingecko", coinId: "ondo-us-dollar-yield" }],
  };
  assert.throws(() => parseAssets({ assets: [invalidAsset] }), /minSources/);
  assert.throws(() => parseAssets({ assets: [{ ...invalidAsset, minSources: 1 }, { ...invalidAsset, minSources: 1 }] }), /Duplicate asset id/);
});

test("median and outlier filtering preserve the agreeing provider observations", () => {
  assert.equal(median([100n, 103n]), 102n);
  assert.equal(withinDeviation(102n, 100n, "2"), true);
  assert.equal(withinDeviation(103n, 100n, "2"), false);
  const decision = decideRound(
    ASSET!,
    [point("coingecko", "100"), point("defillama", "100.5"), point("extra", "130")],
    300,
    600,
    null,
    null,
    300,
  );
  assert.equal(decision.decision, "PUBLISH");
  assert.equal(decision.price, "100.25");
  assert.equal(decision.sourceCount, 2);
});

test("stale sources cannot meet the minimum source count", () => {
  const decision = decideRound(
    ASSET!,
    [point("coingecko", "100", 400), point("defillama", "100", 400)],
    300,
    1500,
    null,
    null,
    300,
  );
  assert.equal(decision.decision, "SKIP");
  assert.equal(decision.reason, "insufficient_sources");
  assert.equal(decision.sourceCount, 0);
});

test("disagreeing market sources are skipped rather than averaged", () => {
  const decision = decideRound(
    ASSET!,
    [point("coingecko", "0.05"), point("coinpaprika", "0.06")],
    300,
    600,
    null,
    null,
    300,
  );
  assert.equal(decision.decision, "SKIP");
  assert.equal(decision.reason, "sources_disagree");
});

test("large price changes require confirmation in the next round", () => {
  const first = decideRound(
    ASSET!,
    [point("coingecko", "1.2"), point("defillama", "1.205")],
    300,
    600,
    "1",
    null,
    300,
  );
  assert.equal(first.decision, "HOLD");
  const confirmed = decideRound(
    ASSET!,
    [point("coingecko", "1.2", 1499), point("defillama", "1.205", 1499)],
    600,
    1500,
    "1",
    { bucketTs: 300, price: first.price! },
    300,
  );
  assert.equal(confirmed.decision, "PUBLISH");
});

test("large USTRY correction confirms on the configured 30-minute round", async () => {
  const assets = await loadAssets("./service/config/assets.json");
  const ustry = assets.find((asset) => asset.id === "USTRY")!;
  const observation: PricePoint = {
    assetId: "USTRY",
    providerId: "coingecko",
    price: "1.08",
    observedAt: 3599,
    fetchedAt: 3600,
  };
  const first = decideRound(ustry, [observation], 1800, 3600, "2", null, 1800);
  assert.equal(first.decision, "HOLD");
  const confirmed = decideRound(
    ustry,
    [{ ...observation, observedAt: 5399, fetchedAt: 5400 }],
    3600,
    5400,
    "2",
    { bucketTs: 1800, price: first.price! },
    1800,
  );
  assert.equal(confirmed.decision, "PUBLISH");
  assert.equal(confirmed.price, "1.08");
});
