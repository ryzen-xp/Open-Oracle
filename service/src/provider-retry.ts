import type { AdapterResult, ProviderAdapter, ProviderError } from "./types.js";

export const MAX_PROVIDER_FETCH_ATTEMPTS = 3;

type AttemptHandler = (result: AdapterResult) => Promise<void>;
type Wait = (milliseconds: number) => Promise<void>;

const defaultWait: Wait = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function fetchProviderWithRetries(
  provider: ProviderAdapter,
  assetIds: readonly string[],
  timeoutMs: number,
  onAttempt?: AttemptHandler,
  wait: Wait = defaultWait,
): Promise<AdapterResult> {
  const requested = [...new Set(assetIds)];
  const pointsByAsset = new Map<string, AdapterResult["points"][number]>();
  const latestErrors = new Map<string, ProviderError>();
  let pending = requested;

  for (let attempt = 1; attempt <= MAX_PROVIDER_FETCH_ATTEMPTS && pending.length > 0; attempt += 1) {
    let response: AdapterResult;
    try {
      response = await provider.fetch(pending, timeoutMs);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unexpected provider failure";
      response = {
        points: [],
        errors: pending.map((assetId) => ({ assetId, code: "request_failed", message })),
      };
    }

    const pendingSet = new Set(pending);
    const attemptPoints = response.points.filter((point) => pendingSet.has(point.assetId));
    for (const point of attemptPoints) pointsByAsset.set(point.assetId, point);
    const successfulAssets = new Set(attemptPoints.map((point) => point.assetId));
    const errorsByAsset = new Map(
      response.errors
        .filter((error) => pendingSet.has(error.assetId))
        .map((error) => [error.assetId, error]),
    );
    const attemptErrors = pending
      .filter((assetId) => !successfulAssets.has(assetId))
      .map((assetId) => errorsByAsset.get(assetId) ?? {
        assetId,
        code: "missing_result",
        message: `${provider.id} returned no price or error for ${assetId}`,
      });

    for (const point of attemptPoints) latestErrors.delete(point.assetId);
    for (const error of attemptErrors) latestErrors.set(error.assetId, error);
    await onAttempt?.({ points: attemptPoints, errors: attemptErrors });
    pending = attemptErrors.map((error) => error.assetId);

    if (pending.length > 0 && attempt < MAX_PROVIDER_FETCH_ATTEMPTS) {
      await wait(500 * 2 ** (attempt - 1));
    }
  }

  return {
    points: [...pointsByAsset.values()],
    errors: pending.flatMap((assetId) => {
      const error = latestErrors.get(assetId);
      return error ? [error] : [];
    }),
  };
}
