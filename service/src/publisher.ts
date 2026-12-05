import { Keypair, rpc, TransactionBuilder } from "@stellar/stellar-sdk";
import type { AppConfig } from "./config.js";
import { autoRegisterAssets } from "./config.js";
import type { ArtifactState } from "./artifacts.js";
import type { Database, PublishIntent } from "./db.js";
import { decimalToScaled, scaledToDecimal } from "./price-math.js";
import type { ServiceMetrics } from "./metrics.js";
import type { AssetConfig } from "./types.js";
import { Client, type Asset } from "./contracts/generated/oracle/src/index.js";

const NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
const DECIMALS = 14;
const MAX_TX_WAIT_SEC = 30;

function symbolicAsset(assetId: string): Asset {
  return { tag: "Other", values: [assetId] };
}

export class OraclePublisher {
  readonly publisherKeypair: Keypair;
  private readonly adminKeypair: Keypair | null;
  private readonly server: rpc.Server;
  assetsRegistered = false;

  constructor(
    private readonly config: AppConfig,
    private readonly database: Database,
    private readonly assets: readonly AssetConfig[],
    private readonly metrics: ServiceMetrics,
  ) {
    if (!config.PUBLISHER_SECRET_KEY) {
      throw new Error("PUBLISHER_SECRET_KEY is required to run the publisher");
    }
    this.publisherKeypair = Keypair.fromSecret(config.PUBLISHER_SECRET_KEY);
    this.adminKeypair = config.ADMIN_SECRET_KEY ? Keypair.fromSecret(config.ADMIN_SECRET_KEY) : null;
    if (autoRegisterAssets(config) && !this.adminKeypair) {
      throw new Error("ADMIN_SECRET_KEY is required when AUTO_REGISTER_ASSETS=true");
    }
    this.server = new rpc.Server(config.SOROBAN_RPC_URL, { timeout: config.MAX_PROVIDER_TIMEOUT_MS });
  }

  async verifyContract(artifact: ArtifactState): Promise<{ decimals: number; resolution: number; assets: Asset[] }> {
    const client = this.createClient(artifact, this.publisherKeypair);
    const [{ result: decimals }, { result: resolution }, { result: assets }] = await Promise.all([
      client.decimals(),
      client.resolution(),
      client.assets(),
    ]);
    if (decimals !== DECIMALS) throw new Error(`Contract decimals mismatch: expected ${DECIMALS}, got ${decimals}`);
    if (resolution !== this.config.ROUND_INTERVAL_SEC) {
      throw new Error(`Contract resolution mismatch: expected ${this.config.ROUND_INTERVAL_SEC}, got ${resolution}`);
    }
    return { decimals, resolution, assets };
  }

  async ensureAssets(artifact: ArtifactState): Promise<void> {
    const { assets } = await this.verifyContract(artifact);
    const assetClient = this.createClient(artifact, this.adminKeypair);
    const symbols = new Set(assets.flatMap((asset) =>
      asset.tag === "Other" && typeof asset.values[0] === "string" ? [asset.values[0]] : [],
    ));
    for (const asset of this.assets) {
      if (symbols.has(asset.id)) continue;
      if (!autoRegisterAssets(this.config)) {
        console.error(`Oracle contract is missing Other(${asset.id}); add it with the admin key or enable AUTO_REGISTER_ASSETS`);
        this.assetsRegistered = false;
        return;
      }
      if (!this.adminKeypair) throw new Error("ADMIN_SECRET_KEY is required to register assets");
      const tx = await assetClient.add_asset({ asset: symbolicAsset(asset.id) }, { timeoutInSeconds: MAX_TX_WAIT_SEC });
      await tx.signAndSend();
      console.info(`Registered Other(${asset.id}) on the testnet oracle`);
    }
    this.assetsRegistered = true;
  }

  async readLatest(artifact: ArtifactState, assetId: string): Promise<{ price: string; timestamp: number } | null> {
    const client = this.createClient(artifact, this.publisherKeypair);
    const { result } = await client.lastprice({ asset: symbolicAsset(assetId) });
    if (!result) return null;
    return {
      price: scaledToDecimal(result.price, DECIMALS),
      timestamp: Number(result.timestamp),
    };
  }

  async submitIntent(artifact: ArtifactState, intent: PublishIntent): Promise<void> {
    const asset = this.assets.find((item) => item.id === intent.assetId);
    if (!asset) throw new Error(`Publish intent references unconfigured asset ${intent.assetId}`);
    if (Math.floor(Date.now() / 1000) - intent.sourceObservedAt > asset.maxAgeSec) {
      await this.database.markIntentState(intent.intentKey, "FAILED", "Source observations expired before publication");
      console.warn(`Skipped stale publish intent ${intent.intentKey}`);
      return;
    }
    const client = this.createClient(artifact, this.publisherKeypair);
    const tx = await client.set_price({
      asset: symbolicAsset(intent.assetId),
      price: decimalToScaled(intent.price, DECIMALS),
      timestamp: BigInt(intent.bucketTs),
    }, { timeoutInSeconds: MAX_TX_WAIT_SEC });
    await tx.signAuthEntries({ signAuthEntry: this.publisherKeypair });
    if (!tx.raw) throw new Error("Contract client produced no transaction builder");
    const transaction = tx.raw.build();
    transaction.sign(this.publisherKeypair);
    const txHash = Buffer.from(transaction.hash()).toString("hex");
    const txXdr = transaction.toXDR();
    await this.database.markSubmitted(intent, txHash, txXdr);
    let response: Awaited<ReturnType<rpc.Server["sendTransaction"]>>;
    try {
      response = await this.server.sendTransaction(transaction);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown RPC submission error";
      console.error(`RPC submission for ${intent.intentKey} is uncertain; it remains SUBMITTED for reconciliation: ${message}`);
      return;
    }
    if (response.status === "ERROR") {
      await this.database.markIntentState(intent.intentKey, "FAILED", "Soroban RPC rejected the transaction");
      console.error(`Soroban RPC rejected publish intent ${intent.intentKey}`);
      return;
    }
    console.info(`Submitted ${intent.intentKey} as ${txHash}`);
  }

  async reconcileSubmitted(): Promise<void> {
    const intents = await this.database.getSubmittedIntents();
    for (const intent of intents) {
      try {
        await this.reconcileIntent(intent);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown reconciliation failure";
        console.error(`Could not reconcile ${intent.intentKey}: ${message}`);
      }
    }
  }

  async publishPending(artifact: ArtifactState): Promise<void> {
    if (!this.assetsRegistered) return;
    const intents = await this.database.getPendingIntents();
    for (const intent of intents) {
      try {
        if (intent.attempts > 0) this.metrics.retries += 1;
        await this.submitIntent(artifact, intent);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown submit failure";
        console.error(`Could not publish ${intent.intentKey}: ${message}`);
        if (intent.attempts >= 4) {
          await this.database.markIntentState(intent.intentKey, "FAILED", message);
        } else {
          await this.database.markIntentState(intent.intentKey, "EXPIRED", message);
        }
      }
    }
  }

  private async reconcileIntent(intent: PublishIntent): Promise<void> {
    if (!intent.txHash || !intent.txXdr) {
      await this.database.markIntentState(intent.intentKey, "EXPIRED", "Submitted intent is missing its transaction hash or XDR");
      return;
    }
    const response = await this.server.getTransaction(intent.txHash);
    if (response.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      await this.database.markIntentState(intent.intentKey, "CONFIRMED");
      console.info(`Confirmed ${intent.intentKey} (${intent.txHash})`);
      return;
    }
    if (response.status === rpc.Api.GetTransactionStatus.FAILED) {
      await this.database.markIntentState(intent.intentKey, "FAILED", "Transaction failed on-chain");
      console.error(`Transaction failed on-chain for ${intent.intentKey}`);
      return;
    }
    if (response.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
      const asset = this.assets.find((item) => item.id === intent.assetId);
      if (!asset || Math.floor(Date.now() / 1000) - intent.sourceObservedAt > asset.maxAgeSec) {
        await this.database.markIntentState(intent.intentKey, "FAILED", "Source observations expired before transaction inclusion");
        return;
      }
      const transaction = TransactionBuilder.fromXDR(intent.txXdr, NETWORK_PASSPHRASE);
      this.metrics.retries += 1;
      const resend = await this.server.sendTransaction(transaction);
      if (resend.status === "ERROR") {
        await this.database.markIntentState(intent.intentKey, "EXPIRED", "Transaction was not found and could not be resubmitted");
      }
    }
  }

  private createClient(artifact: ArtifactState, keypair: Keypair | null): Client {
    return new Client({
      contractId: artifact.contractId,
      rpcUrl: this.config.SOROBAN_RPC_URL,
      networkPassphrase: NETWORK_PASSPHRASE,
      ...(keypair
        ? {
            publicKey: keypair.publicKey(),
            signTransaction: keypair,
            signAuthEntry: keypair,
          }
        : {}),
    });
  }
}
