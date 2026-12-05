import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchProviderWithRetries } from "./provider-retry.js";
import type { AdapterResult, ProviderAdapter } from "./types.js";

test("retries only failed assets and preserves successful first-attempt prices", async () => {
  const calls: string[][] = [];
  const provider: ProviderAdapter = {
    id: "coingecko",
    supports: ["A", "B"],
    async fetch(assetIds): Promise<AdapterResult> {
      calls.push([...assetIds]);
      if (calls.length === 1) {
        return {
          points: [{ assetId: "A", price: "1", observedAt: 300, fetchedAt: 300, providerId: "coingecko" }],
          errors: [{ assetId: "B", code: "timeout", message: "Temporary timeout" }],
        };
      }
      return {
        points: [{ assetId: "B", price: "2", observedAt: 300, fetchedAt: 300, providerId: "coingecko" }],
        errors: [],
      };
    },
  };

  const result = await fetchProviderWithRetries(provider, ["A", "B"], 1000, undefined, async () => {});

  assert.deepEqual(calls, [["A", "B"], ["B"]]);
  assert.deepEqual(result.points.map((point) => point.assetId), ["A", "B"]);
  assert.deepEqual(result.errors, []);
});

test("stops retrying a failed asset after the configured attempt limit", async () => {
  let calls = 0;
  const provider: ProviderAdapter = {
    id: "defillama",
    supports: ["A"],
    async fetch(assetIds): Promise<AdapterResult> {
      calls += 1;
      return {
        points: [],
        errors: assetIds.map((assetId) => ({ assetId, code: "request_failed", message: "Unavailable" })),
      };
    },
  };

  const result = await fetchProviderWithRetries(provider, ["A"], 1000, undefined, async () => {});

  assert.equal(calls, 3);
  assert.equal(result.errors[0]?.assetId, "A");
});
