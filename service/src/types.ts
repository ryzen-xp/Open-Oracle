export type ProviderId = "coingecko" | "coinpaprika" | "defillama" | "coinbase" | "kraken";
export type AssetClass = "crypto" | "stablecoin" | "rwa" | "commodity";

export type AssetSource =
  | { provider: "coingecko"; coinId: string }
  | { provider: "coinpaprika"; coinId: string }
  | { provider: "defillama"; coin: string }
  | { provider: "coinbase"; product: string }
  | { provider: "kraken"; pair: string };

export interface AssetConfig {
  id: string;
  name: string;
  assetClass: AssetClass;
  sources: readonly AssetSource[];
  minSources: number;
  maxAgeSec: number;
  maxDeviationPct: string;
  maxRoundChangePct: string;
}

export interface PricePoint {
  assetId: string;
  price: string;
  observedAt: number;
  fetchedAt: number;
  providerId: string;
}

export interface ProviderError {
  assetId: string;
  code: string;
  message: string;
}

export interface AdapterResult {
  points: PricePoint[];
  errors: ProviderError[];
}

export interface ProviderHealth {
  id: string;
  status: "healthy" | "degraded";
  lastSuccessAt: number | null;
  consecutiveFailures: number;
  lastError: string | null;
}

export interface ProviderAdapter {
  readonly id: string;
  readonly supports: readonly string[];
  fetch(assetIds: readonly string[], timeoutMs: number): Promise<AdapterResult>;
}

export interface RoundDecision {
  assetId: string;
  bucketTs: number;
  sourceObservedAt: number | null;
  decision: "PUBLISH" | "SKIP" | "HOLD";
  reason: string | null;
  sourceCount: number;
  price: string | null;
  flags: string[];
}
