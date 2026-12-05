import { readFile } from "node:fs/promises";
import path from "node:path";
import { percentToBasisPoints } from "./price-math.js";
import type { AssetClass, AssetConfig, AssetSource, ProviderId } from "./types.js";

const PROVIDERS: readonly ProviderId[] = ["coingecko", "coinpaprika", "defillama", "coinbase", "kraken"];
const CLASSES: readonly AssetClass[] = ["crypto", "stablecoin", "rwa", "commodity"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value.trim();
}

function parseSource(value: unknown, label: string): AssetSource {
  if (!isRecord(value) || typeof value.provider !== "string" || !PROVIDERS.includes(value.provider as ProviderId)) {
    throw new Error(`${label}.provider is unsupported`);
  }
  const provider = value.provider as ProviderId;
  switch (provider) {
    case "coingecko":
    case "coinpaprika":
    {
      const coinId = requiredString(value.coinId, `${label}.coinId`);
      if (!/^[a-z0-9][a-z0-9-]{0,100}$/.test(coinId)) throw new Error(`${label}.coinId has invalid characters`);
      return { provider, coinId };
    }
    case "defillama": {
      const coin = requiredString(value.coin, `${label}.coin`);
      if (!/^[a-z0-9-]+:[A-Za-z0-9_:-]{1,160}$/.test(coin)) throw new Error(`${label}.coin must be a DefiLlama chain:token identifier`);
      return { provider, coin };
    }
    case "coinbase": {
      const product = requiredString(value.product, `${label}.product`);
      if (!/^[A-Z0-9]{1,20}$/.test(product)) throw new Error(`${label}.product has invalid characters`);
      return { provider, product };
    }
    case "kraken": {
      const pair = requiredString(value.pair, `${label}.pair`);
      if (!/^[A-Z0-9]{1,32}$/.test(pair)) throw new Error(`${label}.pair has invalid characters`);
      return { provider, pair };
    }
  }
}

export function parseAssets(value: unknown): AssetConfig[] {
  if (!isRecord(value) || !Array.isArray(value.assets) || value.assets.length === 0) {
    throw new Error("Assets config must contain a non-empty assets array");
  }
  const ids = new Set<string>();
  return value.assets.map((item, index) => {
    const label = `assets[${index}]`;
    if (!isRecord(item)) throw new Error(`${label} must be an object`);
    const id = requiredString(item.id, `${label}.id`);
    if (!/^[A-Z0-9_]{1,32}$/.test(id)) throw new Error(`${label}.id must be 1-32 uppercase letters, digits, or underscores`);
    if (ids.has(id)) throw new Error(`Duplicate asset id: ${id}`);
    ids.add(id);
    if (typeof item.assetClass !== "string" || !CLASSES.includes(item.assetClass as AssetClass)) {
      throw new Error(`${label}.assetClass is unsupported`);
    }
    if (!Array.isArray(item.sources) || item.sources.length === 0) {
      throw new Error(`${label}.sources must contain at least one source`);
    }
    const sources = item.sources.map((source, sourceIndex) => parseSource(source, `${label}.sources[${sourceIndex}]`));
    const providers = new Set(sources.map((source) => source.provider));
    if (providers.size !== sources.length) throw new Error(`${label}.sources contains a duplicate provider`);
    const minSources = item.minSources;
    const maxAgeSec = item.maxAgeSec;
    if (!Number.isSafeInteger(minSources) || Number(minSources) < 1 || Number(minSources) > sources.length) {
      throw new Error(`${label}.minSources must be between 1 and its number of sources`);
    }
    if (!Number.isSafeInteger(maxAgeSec) || Number(maxAgeSec) < 1 || Number(maxAgeSec) > 86400) {
      throw new Error(`${label}.maxAgeSec must be between 1 and 86400`);
    }
    const maxDeviationPct = requiredString(item.maxDeviationPct, `${label}.maxDeviationPct`);
    const maxRoundChangePct = requiredString(item.maxRoundChangePct, `${label}.maxRoundChangePct`);
    try {
      if (percentToBasisPoints(maxDeviationPct) <= 0n || percentToBasisPoints(maxRoundChangePct) <= 0n) {
        throw new Error();
      }
    } catch {
      throw new Error(`${label} percentage thresholds must be positive decimal percentages`);
    }
    return {
      id,
      name: requiredString(item.name, `${label}.name`),
      assetClass: item.assetClass as AssetClass,
      sources,
      minSources: Number(minSources),
      maxAgeSec: Number(maxAgeSec),
      maxDeviationPct,
      maxRoundChangePct,
    };
  });
}

export async function loadAssets(filePath: string): Promise<AssetConfig[]> {
  const absolutePath = path.resolve(filePath);
  let contents: string;
  try {
    contents = await readFile(absolutePath, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown file read error";
    throw new Error(`Could not read asset registry at ${absolutePath}: ${message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    throw new Error(`Asset registry at ${absolutePath} is not valid JSON`);
  }
  return parseAssets(parsed);
}
