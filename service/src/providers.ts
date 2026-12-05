import type { AppConfig } from "./config.js";
import type { AssetConfig, AssetSource, AdapterResult, PricePoint, ProviderAdapter, ProviderError, ProviderId } from "./types.js";

class RequestPacer {
  private lastRequestAt = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly minimumIntervalMs: number) {}

  async wait(): Promise<void> {
    let release!: () => void;
    const previous = this.queue;
    this.queue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    const delay = Math.max(0, this.lastRequestAt + this.minimumIntervalMs - Date.now());
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    this.lastRequestAt = Date.now();
    release();
  }
}

function endpoint(base: string, path: string): URL {
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
  url.search = "";
  return url;
}

function sourceFor(asset: AssetConfig, provider: ProviderId): AssetSource | undefined {
  return asset.sources.find((source) => source.provider === provider);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parsePrice(value: unknown): string {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value)) {
    throw new Error("Provider returned an invalid price");
  }
  if (BigInt(value.replace(".", "")) <= 0n) throw new Error("Provider returned a non-positive price");
  return value;
}

export function decimalFromJsonNumber(value: string): string {
  const match = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(value);
  if (!match) throw new Error("Provider returned an invalid numeric price");
  const whole = match[1] ?? "0";
  const fraction = match[2] ?? "";
  const exponent = Number(match[3] ?? "0");
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 100) {
    throw new Error("Provider price exponent is out of range");
  }
  const digits = `${whole}${fraction}`;
  const decimalPosition = whole.length + exponent;
  if (decimalPosition <= 0) return `0.${"0".repeat(-decimalPosition)}${digits}`;
  if (decimalPosition >= digits.length) return `${digits}${"0".repeat(decimalPosition - digits.length)}`;
  return `${digits.slice(0, decimalPosition)}.${digits.slice(decimalPosition)}`;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function timestampFromIso(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const result = Math.floor(Date.parse(value) / 1000);
  return Number.isSafeInteger(result) && result > 0 ? result : fallback;
}

abstract class HttpProvider implements ProviderAdapter {
  abstract readonly id: ProviderId;
  readonly supports: readonly string[];
  protected readonly pacer: RequestPacer;

  constructor(
    protected readonly assets: readonly AssetConfig[],
    protected readonly base: string,
    protected readonly timeoutMs: number,
    providerId: ProviderId,
    minimumIntervalMs = 1000,
  ) {
    this.supports = assets.filter((asset) => sourceFor(asset, providerId)).map((asset) => asset.id);
    this.pacer = new RequestPacer(minimumIntervalMs);
  }

  async fetch(assetIds: readonly string[], timeoutMs = this.timeoutMs): Promise<AdapterResult> {
    const requested = assetIds.filter((assetId) => this.supports.includes(assetId));
    const outcomes = await Promise.all(requested.map(async (assetId) => {
      try {
        await this.pacer.wait();
        return { point: await this.fetchOne(assetId, timeoutMs) };
      } catch (error) {
        return { error: this.toProviderError(assetId, error) };
      }
    }));
    return {
      points: outcomes.flatMap((outcome) => outcome.point ? [outcome.point] : []),
      errors: outcomes.flatMap((outcome) => outcome.error ? [outcome.error] : []),
    };
  }

  protected abstract fetchOne(assetId: string, timeoutMs: number): Promise<PricePoint>;

  protected toProviderError(assetId: string, error: unknown): ProviderError {
    const message = error instanceof Error ? error.message : "Unexpected provider error";
    return { assetId, code: message.includes("timed out") ? "timeout" : "request_failed", message };
  }

  protected async getJson(url: URL, timeoutMs: number): Promise<unknown> {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`Provider returned HTTP ${response.status}`);
    return response.json() as Promise<unknown>;
  }
}

interface CoinbaseTicker {
  data?: {
    amount?: unknown;
    base?: unknown;
    currency?: unknown;
  };
}

class CoinbaseProvider extends HttpProvider {
  readonly id = "coinbase";

  constructor(assets: readonly AssetConfig[], base: string, timeoutMs: number) {
    super(assets, base, timeoutMs, "coinbase");
  }

  protected async fetchOne(assetId: string, timeoutMs: number): Promise<PricePoint> {
    const source = sourceFor(this.assets.find((asset) => asset.id === assetId)!, "coinbase");
    if (!source || source.provider !== "coinbase") throw new Error(`No Coinbase market configured for ${assetId}`);
    const url = endpoint(this.base, `prices/${source.product}-USD/spot`);
    const body = await this.getJson(url, timeoutMs);
    if (!isRecord(body) || !isRecord(body.data)) throw new Error("Coinbase returned an unexpected response");
    const ticker = body as CoinbaseTicker;
    const fetchedAt = Math.floor(Date.now() / 1000);
    if (!ticker.data || ticker.data.base !== source.product || ticker.data.currency !== "USD") {
      throw new Error("Coinbase returned a mismatched currency");
    }
    return {
      assetId,
      price: parsePrice(ticker.data.amount),
      observedAt: fetchedAt,
      fetchedAt,
      providerId: this.id,
    };
  }
}

interface KrakenResponse {
  error?: unknown;
  result?: unknown;
}

class KrakenProvider extends HttpProvider {
  readonly id = "kraken";

  constructor(assets: readonly AssetConfig[], base: string, timeoutMs: number) {
    super(assets, base, timeoutMs, "kraken");
  }

  protected async fetchOne(assetId: string, timeoutMs: number): Promise<PricePoint> {
    const source = sourceFor(this.assets.find((asset) => asset.id === assetId)!, "kraken");
    if (!source || source.provider !== "kraken") throw new Error(`No Kraken market configured for ${assetId}`);
    const url = endpoint(this.base, "public/Ticker");
    url.searchParams.set("pair", source.pair);
    const body = await this.getJson(url, timeoutMs);
    if (!isRecord(body)) throw new Error("Kraken returned an unexpected response");
    const result = body as KrakenResponse;
    if (Array.isArray(result.error) && result.error.length > 0) {
      throw new Error(`Kraken error: ${result.error.join(", ")}`);
    }
    if (!isRecord(result.result)) throw new Error("Kraken response has no ticker result");
    const ticker = Object.values(result.result)[0];
    if (!isRecord(ticker) || !Array.isArray(ticker.c)) throw new Error("Kraken returned an invalid ticker");
    return {
      assetId,
      price: parsePrice(ticker.c[0]),
      observedAt: Math.floor(Date.now() / 1000),
      fetchedAt: Math.floor(Date.now() / 1000),
      providerId: this.id,
    };
  }
}

class CoinGeckoProvider implements ProviderAdapter {
  readonly id = "coingecko";
  readonly supports: readonly string[];
  private readonly pacer = new RequestPacer(5000);

  constructor(
    private readonly assets: readonly AssetConfig[],
    private readonly base: string,
    private readonly apiKey: string | undefined,
    private readonly timeoutMs: number,
  ) {
    this.supports = assets.filter((asset) => sourceFor(asset, "coingecko")).map((asset) => asset.id);
  }

  async fetch(assetIds: readonly string[], timeoutMs = this.timeoutMs): Promise<AdapterResult> {
    const requested = assetIds.filter((assetId) => this.supports.includes(assetId));
    if (requested.length === 0) return { points: [], errors: [] };
    try {
      await this.pacer.wait();
      const url = endpoint(this.base, "simple/price");
      url.searchParams.set("ids", requested.map((assetId) => {
        const source = sourceFor(this.assets.find((asset) => asset.id === assetId)!, "coingecko");
        return source?.provider === "coingecko" ? source.coinId : "";
      }).join(","));
      url.searchParams.set("vs_currencies", "usd");
      url.searchParams.set("include_last_updated_at", "true");
      const response = await fetch(url, {
        signal: AbortSignal.timeout(timeoutMs),
        ...(this.apiKey ? { headers: { "x-cg-demo-api-key": this.apiKey } } : {}),
      });
      if (!response.ok) throw new Error(`CoinGecko returned HTTP ${response.status}`);
      const body = await response.text();
      const points: PricePoint[] = [];
      const errors: ProviderError[] = [];
      const fetchedAt = Math.floor(Date.now() / 1000);
      for (const assetId of requested) {
        const source = sourceFor(this.assets.find((asset) => asset.id === assetId)!, "coingecko");
        if (!source || source.provider !== "coingecko") continue;
        try {
          const block = new RegExp(`"${escapeRegex(source.coinId)}"\\s*:\\s*\\{([^}]*)\\}`).exec(body)?.[1];
          const token = block ? /"usd"\s*:\s*(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(block)?.[1] : undefined;
          if (!token) throw new Error("CoinGecko response did not contain a USD price");
          const timestamp = block ? /"last_updated_at"\s*:\s*(\d+)/.exec(block)?.[1] : undefined;
          points.push({
            assetId,
            price: parsePrice(decimalFromJsonNumber(token)),
            observedAt: timestamp && Number.isSafeInteger(Number(timestamp)) ? Number(timestamp) : fetchedAt,
            fetchedAt,
            providerId: this.id,
          });
        } catch (error) {
          errors.push(this.toProviderError(assetId, error));
        }
      }
      return { points, errors };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unexpected CoinGecko error";
      return {
        points: [],
        errors: requested.map((assetId) => ({
          assetId,
          code: message.includes("timed out") ? "timeout" : "request_failed",
          message,
        })),
      };
    }
  }

  private toProviderError(assetId: string, error: unknown): ProviderError {
    const message = error instanceof Error ? error.message : "Unexpected CoinGecko error";
    return { assetId, code: "invalid_response", message };
  }
}

class CoinPaprikaProvider extends HttpProvider {
  readonly id = "coinpaprika";

  constructor(assets: readonly AssetConfig[], base: string, timeoutMs: number) {
    super(assets, base, timeoutMs, "coinpaprika", 1000);
  }

  protected async fetchOne(assetId: string, timeoutMs: number): Promise<PricePoint> {
    const asset = this.assets.find((item) => item.id === assetId);
    const source = asset && sourceFor(asset, "coinpaprika");
    if (!source || source.provider !== "coinpaprika") throw new Error(`No CoinPaprika market configured for ${assetId}`);
    const url = endpoint(this.base, `tickers/${source.coinId}`);
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`CoinPaprika returned HTTP ${response.status}`);
    const body = await response.text();
    const usd = /"USD"\s*:\s*\{([^}]*)\}/.exec(body)?.[1];
    const token = usd ? /"price"\s*:\s*(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(usd)?.[1] : undefined;
    if (!token) throw new Error("CoinPaprika response did not contain a USD price");
    const timestamp = /"last_updated"\s*:\s*"([^"]+)"/.exec(body)?.[1];
    const fetchedAt = Math.floor(Date.now() / 1000);
    return {
      assetId,
      price: parsePrice(decimalFromJsonNumber(token)),
      observedAt: timestampFromIso(timestamp, fetchedAt),
      fetchedAt,
      providerId: this.id,
    };
  }
}

class DefiLlamaProvider implements ProviderAdapter {
  readonly id = "defillama";
  readonly supports: readonly string[];
  private readonly pacer = new RequestPacer(5000);

  constructor(
    private readonly assets: readonly AssetConfig[],
    private readonly base: string,
    private readonly timeoutMs: number,
  ) {
    this.supports = assets.filter((asset) => sourceFor(asset, "defillama")).map((asset) => asset.id);
  }

  async fetch(assetIds: readonly string[], timeoutMs = this.timeoutMs): Promise<AdapterResult> {
    const requested = assetIds.filter((assetId) => this.supports.includes(assetId));
    if (requested.length === 0) return { points: [], errors: [] };
    try {
      await this.pacer.wait();
      const coins = requested.map((assetId) => {
        const source = sourceFor(this.assets.find((asset) => asset.id === assetId)!, "defillama");
        return source?.provider === "defillama" ? source.coin : "";
      });
      const url = endpoint(this.base, `prices/current/${coins.join(",")}`);
      url.searchParams.set("searchWidth", "6h");
      const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) throw new Error(`DefiLlama returned HTTP ${response.status}`);
      const body = await response.text();
      const fetchedAt = Math.floor(Date.now() / 1000);
      const points: PricePoint[] = [];
      const errors: ProviderError[] = [];
      for (const assetId of requested) {
        const source = sourceFor(this.assets.find((asset) => asset.id === assetId)!, "defillama");
        if (!source || source.provider !== "defillama") continue;
        try {
          const block = new RegExp(`"${escapeRegex(source.coin)}"\\s*:\\s*\\{([^}]*)\\}`).exec(body)?.[1];
          const token = block ? /"price"\s*:\s*(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(block)?.[1] : undefined;
          if (!token) throw new Error("DefiLlama response did not contain a token price");
          const timestamp = block ? /"timestamp"\s*:\s*(\d+)/.exec(block)?.[1] : undefined;
          points.push({
            assetId,
            price: parsePrice(decimalFromJsonNumber(token)),
            observedAt: timestamp && Number.isSafeInteger(Number(timestamp)) ? Number(timestamp) : fetchedAt,
            fetchedAt,
            providerId: this.id,
          });
        } catch (error) {
          errors.push({
            assetId,
            code: "invalid_response",
            message: error instanceof Error ? error.message : "Unexpected DefiLlama error",
          });
        }
      }
      return { points, errors };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unexpected DefiLlama error";
      return {
        points: [],
        errors: requested.map((assetId) => ({
          assetId,
          code: message.includes("timed out") ? "timeout" : "request_failed",
          message,
        })),
      };
    }
  }
}

export function createProviders(config: AppConfig, assets: readonly AssetConfig[]): readonly ProviderAdapter[] {
  const providers: ProviderAdapter[] = [
    new CoinGeckoProvider(assets, config.COINGECKO_API_BASE, config.COINGECKO_API_KEY, config.MAX_PROVIDER_TIMEOUT_MS),
    new CoinPaprikaProvider(assets, config.COINPAPRIKA_API_BASE, config.MAX_PROVIDER_TIMEOUT_MS),
    new DefiLlamaProvider(assets, config.DEFILLAMA_API_BASE, config.MAX_PROVIDER_TIMEOUT_MS),
    new CoinbaseProvider(assets, config.COINBASE_API_BASE, config.MAX_PROVIDER_TIMEOUT_MS),
    new KrakenProvider(assets, config.KRAKEN_API_BASE, config.MAX_PROVIDER_TIMEOUT_MS),
  ];
  return providers.filter((provider) => provider.supports.length > 0);
}
