export interface AppConfig {
  NODE_ENV: "development" | "test" | "production";
  HOST: string;
  PORT: number;
  DATABASE_URL: string;
  NETWORK: "testnet";
  SOROBAN_RPC_URL: string;
  CAATINGA_ARTIFACTS_PATH: string;
  ASSETS_CONFIG_PATH: string;
  ROUND_INTERVAL_SEC: number;
  PUBLISHER_SECRET_KEY: string;
  ADMIN_SECRET_KEY?: string;
  AUTO_REGISTER_ASSETS: "true" | "false";
  COINGECKO_API_BASE: string;
  COINGECKO_API_KEY?: string;
  COINPAPRIKA_API_BASE: string;
  DEFILLAMA_API_BASE: string;
  COINBASE_API_BASE: string;
  KRAKEN_API_BASE: string;
  MAX_PROVIDER_TIMEOUT_MS: number;
}

function readString(env: NodeJS.ProcessEnv, name: string, fallback?: string): string {
  const value = env[name] ?? fallback;
  if (value === undefined || value.length === 0) throw new Error(`${name} is required`);
  return value;
}

function readUrl(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const value = readString(env, name, fallback);
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
  } catch {
    throw new Error(`${name} must be a valid HTTP(S) URL`);
  }
  return value;
}

function readDatabaseUrl(env: NodeJS.ProcessEnv): string {
  const value = readString(env, "DATABASE_URL");
  try {
    const url = new URL(value);
    if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") throw new Error();
  } catch {
    throw new Error("DATABASE_URL must be a valid postgres:// or postgresql:// URL");
  }
  return value;
}

function readInteger(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name] ?? String(fallback);
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be an integer`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max}`);
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = env.NODE_ENV ?? "development";
  if (nodeEnv !== "development" && nodeEnv !== "test" && nodeEnv !== "production") {
    throw new Error("NODE_ENV must be development, test, or production");
  }
  if (env.NETWORK !== undefined && env.NETWORK !== "testnet") {
    throw new Error("This service only supports NETWORK=testnet");
  }
  const autoRegisterAssets = env.AUTO_REGISTER_ASSETS ?? "false";
  if (autoRegisterAssets !== "true" && autoRegisterAssets !== "false") {
    throw new Error("AUTO_REGISTER_ASSETS must be true or false");
  }
  const publisherSecret = readString(env, "PUBLISHER_SECRET_KEY");
  const adminSecret = env.ADMIN_SECRET_KEY;
  const coinGeckoKey = env.COINGECKO_API_KEY;
  const config: AppConfig = {
    NODE_ENV: nodeEnv,
    HOST: readString(env, "HOST", "127.0.0.1"),
    PORT: readInteger(env, "PORT", 8080, 1, 65535),
    DATABASE_URL: readDatabaseUrl(env),
    NETWORK: "testnet",
    PUBLISHER_SECRET_KEY: publisherSecret,
    SOROBAN_RPC_URL: readUrl(env, "SOROBAN_RPC_URL", "https://soroban-testnet.stellar.org"),
    CAATINGA_ARTIFACTS_PATH: readString(env, "CAATINGA_ARTIFACTS_PATH", "./caatinga.artifacts.json"),
    ASSETS_CONFIG_PATH: readString(env, "ASSETS_CONFIG_PATH", "./service/config/assets.json"),
    ROUND_INTERVAL_SEC: readInteger(env, "ROUND_INTERVAL_SEC", 1800, 30, 86400),
    AUTO_REGISTER_ASSETS: autoRegisterAssets,
    COINGECKO_API_BASE: readUrl(env, "COINGECKO_API_BASE", "https://api.coingecko.com/api/v3"),
    COINPAPRIKA_API_BASE: readUrl(env, "COINPAPRIKA_API_BASE", "https://api.coinpaprika.com/v1"),
    DEFILLAMA_API_BASE: readUrl(env, "DEFILLAMA_API_BASE", "https://coins.llama.fi"),
    COINBASE_API_BASE: readUrl(env, "COINBASE_API_BASE", "https://api.coinbase.com/v2"),
    KRAKEN_API_BASE: readUrl(env, "KRAKEN_API_BASE", "https://api.kraken.com/0"),
    MAX_PROVIDER_TIMEOUT_MS: readInteger(env, "MAX_PROVIDER_TIMEOUT_MS", 8000, 1000, 60000),
  };
  if (adminSecret !== undefined && adminSecret.length > 0) config.ADMIN_SECRET_KEY = adminSecret;
  if (coinGeckoKey !== undefined && coinGeckoKey.length > 0) config.COINGECKO_API_KEY = coinGeckoKey;
  return config;
}

export function autoRegisterAssets(config: AppConfig): boolean {
  return config.AUTO_REGISTER_ASSETS === "true";
}
