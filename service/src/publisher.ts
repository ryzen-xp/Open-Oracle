import { rpc, TransactionBuilder } from "@stellar/stellar-sdk";
import type { AppConfig } from "./config.js";
import { autoRegisterAssets } from "./config.js";
import type { ArtifactState } from "./artifacts.js";
import type { Database } from "./db.js";
import { decimalToScaled, scaledToDecimal } from "./price-math.js";
import type { ServiceMetrics } from "./metrics.js";
import type { ServiceState } from "./state.js";
import type { AssetConfig } from "./types.js";
import type { EnvKeySigner } from "./signer.js";
import { Client, type Asset, type PriceUpdate } from "./contracts/generated/oracle/src/index.js";

const NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
const DECIMALS = 14;
const MAX_TX_WAIT_SEC = 30;

function symbolicAsset(assetId: string): Asset {
  return { tag: "Other", values: [assetId] };
}

function rpcRejection(response: rpc.Api.SendTransactionResponse): string {
  const errorXdr = response.errorResult?.toXDR("base64");
  const diagnostics = response.diagnosticEvents?.length ?? 0;
  return `Soroban RPC rejected transaction${errorXdr ? `; errorResultXdr=${errorXdr}` : ""}${diagnostics > 0 ? `; diagnosticEvents=${diagnostics}` : ""}`;
}

export interface PendingIntent {
  intentKey: string;
  assetId: string;
  bucketTs: number;
  sourceObservedAt: number;
  price: string;
}

export class OraclePublisher {
  private readonly server: rpc.Server;
  assetsRegistered = false;

  constructor(
    private readonly config: AppConfig,
    private readonly database: Database,
    private readonly assets: readonly AssetConfig[],
    private readonly metrics: ServiceMetrics,
    // EnvKeySigner used directly because stellar-sdk Client requires
    // the raw Keypair for signing — the Signer interface is defined for
    // future KMS integration; publisher adapts once Client supports it.
    private readonly publisherSigner: EnvKeySigner,
    private readonly adminSigner: EnvKeySigner | null,
  ) {
    if (autoRegisterAssets(config) && !adminSigner) {
      throw new Error("ADMIN_SECRET_KEY is required when AUTO_REGISTER_ASSETS=true");
    }
    this.server = new rpc.Server(config.SOROBAN_RPC_URL, { timeout: config.MAX_PROVIDER_TIMEOUT_MS });
  }

  async verifyContract(artifact: ArtifactState): Promise<{ decimals: number; resolution: number; assets: Asset[]; version: number }> {
    const client = this.createClient(artifact, this.publisherSigner);
    const [{ result: decimals }, { result: resolution }, { result: assets }, { result: version }] = await Promise.all([
      client.decimals(),
      client.resolution(),
      client.assets(),
      client.version(),
    ]);
    if (decimals !== DECIMALS) throw new Error(`Contract decimals mismatch: expected ${DECIMALS}, got ${decimals}`);
    if (resolution !== this.config.ROUND_INTERVAL_SEC) {
      throw new Error(`Contract resolution mismatch: expected ${this.config.ROUND_INTERVAL_SEC}, got ${resolution}`);
    }
    return { decimals, resolution, assets, version };
  }

  async ensureAssets(artifact: ArtifactState): Promise<void> {
    const { assets } = await this.verifyContract(artifact);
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
      if (!this.adminSigner) throw new Error("ADMIN_SECRET_KEY is required to register assets");
      const assetClient = this.createClient(artifact, this.adminSigner);
      const tx = await assetClient.add_asset({ asset: symbolicAsset(asset.id) }, { timeoutInSeconds: MAX_TX_WAIT_SEC });
      await tx.signAndSend();
      console.info(`Registered Other(${asset.id}) on the testnet oracle`);
    }
    this.assetsRegistered = true;
  }

  async readLatestPrices(artifact: ArtifactState, assetIds: readonly string[]): Promise<Map<string, { price: string; timestamp: number }>> {
    const client = this.createClient(artifact, this.publisherSigner);
    const { result } = await client.lastprices({
      assets: assetIds.map((id) => symbolicAsset(id)),
    });
    const out = new Map<string, { price: string; timestamp: number }>();
    for (const [i, entry] of result.entries()) {
      const id = assetIds[i];
      if (id && entry) {
        out.set(id, { price: scaledToDecimal(entry.price, DECIMALS), timestamp: Number(entry.timestamp) });
      }
    }
    return out;
  }

  async reconcileSubmitted(): Promise<void> {
    const batches = await this.database.getSubmittedBatches();
    for (const batch of batches) {
      try {
        await this.reconcileBatch(batch);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown reconciliation failure";
        console.error(`Could not reconcile batch ${batch.txHash}: ${message}`);
      }
    }
  }

  async submitBatch(artifact: ArtifactState, intents: readonly PendingIntent[], state: ServiceState): Promise<void> {
    if (intents.length === 0) return;
    const client = this.createClient(artifact, this.publisherSigner);

    // Check on-chain state for each asset to skip already-published intents.
    const { result: latestPrices } = await client.lastprices({
      assets: intents.map((intent) => symbolicAsset(intent.assetId)),
    });
    const eligible: PendingIntent[] = [];
    for (const [i, intent] of intents.entries()) {
      const latest = latestPrices[i];
      if (latest && latest.timestamp >= BigInt(intent.bucketTs)) {
        console.warn(`Skipped already-published intent ${intent.intentKey}`);
      } else {
        eligible.push(intent);
      }
    }
    if (eligible.length === 0) return;

    const updates: PriceUpdate[] = eligible.map((intent) => ({
      asset: symbolicAsset(intent.assetId),
      price: decimalToScaled(intent.price, DECIMALS),
      timestamp: BigInt(intent.bucketTs),
    }));

    const tx = await client.set_prices({ updates }, { timeoutInSeconds: MAX_TX_WAIT_SEC });
    if (tx.result.isErr()) {
      const message = `Oracle rejected simulated price batch: ${tx.result.unwrapErr().message}`;
      console.error(message);
      this.metrics.recordPublishError();
      return;
    }

    const publisherAddress = this.publisherSigner.publicKey;
    if (tx.needsNonInvokerSigningBy().includes(publisherAddress)) {
      await tx.signAuthEntries({ signAuthEntry: this.publisherSigner.keypairRaw });
    }
    const additionalSigners = tx.needsNonInvokerSigningBy().filter((address) => address !== publisherAddress);
    if (additionalSigners.length > 0) {
      throw new Error(`Price batch requires unsupported signers: ${additionalSigners.join(", ")}`);
    }
    await tx.sign();
    const transaction = tx.signed;
    if (!transaction) throw new Error("Contract client produced no signed transaction");

    const txHash = Buffer.from(transaction.hash()).toString("hex");
    const txXdr = transaction.toXDR();
    const batchId = eligible[0]!.intentKey;
    const intentKeys = eligible.map((intent) => intent.intentKey);

    // Persist BEFORE sending — crash-safe: on restart we reconcile by hash.
    await this.database.persistBatch({ batchId, bucketTs: eligible[0]!.bucketTs, txHash, txXdr, intentKeys });

    let response: Awaited<ReturnType<rpc.Server["sendTransaction"]>>;
    try {
      response = await this.server.sendTransaction(transaction);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown RPC submission error";
      console.error(`Price batch submission uncertain; remains SUBMITTED for reconciliation: ${message}`);
      return;
    }

    if (response.status === "ERROR") {
      const message = rpcRejection(response);
      await this.database.failBatch(batchId, message);
      console.error(message);
      this.metrics.recordPublishError();
      return;
    }

    console.info(`Submitted price batch ts=${eligible[0]!.bucketTs} (${eligible.length} assets) hash=${txHash} status=${response.status}`);
  }

  private async reconcileBatch(batch: Awaited<ReturnType<Database["getSubmittedBatches"]>>[number]): Promise<void> {
    const response = await this.server.getTransaction(batch.txHash);

    if (response.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      await this.database.confirmBatch(batch.batchId);
      console.info(`Confirmed price batch ${batch.txHash} (${batch.intentKeys.length} assets)`);
      this.metrics.recordConfirm();
      return;
    }

    if (response.status === rpc.Api.GetTransactionStatus.FAILED) {
      await this.database.failBatch(batch.batchId, "Price batch transaction failed on-chain");
      console.error(`Price batch failed on-chain (${batch.txHash})`);
      this.metrics.recordPublishError();
      return;
    }

    if (response.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
      // Check whether source observations are still fresh enough to retry.
      const nowSec = Math.floor(Date.now() / 1000);
      const stale = batch.intentKeys.some((key) => {
        const assetId = key.split(":")[0] ?? "";
        const asset = this.assets.find((a) => a.id === assetId);
        // bucketTs used as proxy for sourceObservedAt (conservative: may retry once more)
        return !asset || nowSec - batch.bucketTs > asset.maxAgeSec;
      });
      if (stale) {
        await this.database.failBatch(batch.batchId, "Source observations expired before transaction inclusion");
        return;
      }
      const transaction = TransactionBuilder.fromXDR(batch.txXdr, NETWORK_PASSPHRASE);
      this.metrics.recordRetry();
      const resend = await this.server.sendTransaction(transaction);
      if (resend.status === "ERROR") {
        const message = rpcRejection(resend);
        await this.database.failBatch(batch.batchId, message);
        console.error(message);
      } else {
        console.info(`Resubmitted price batch ${batch.txHash} (${resend.status})`);
      }
    }
  }

  private createClient(artifact: ArtifactState, signer: EnvKeySigner): Client {
    return new Client({
      contractId: artifact.contractId,
      rpcUrl: this.config.SOROBAN_RPC_URL,
      networkPassphrase: NETWORK_PASSPHRASE,
      publicKey: signer.publicKey,
      signTransaction: signer.keypairRaw,
      signAuthEntry: signer.keypairRaw,
    });
  }
}
