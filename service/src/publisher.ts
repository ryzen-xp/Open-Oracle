import { Keypair, rpc, TransactionBuilder } from "@stellar/stellar-sdk";
import type { AppConfig } from "./config.js";
import { autoRegisterAssets } from "./config.js";
import type { ArtifactState } from "./artifacts.js";
import type { Database, PublishIntent } from "./db.js";
import { decimalToScaled, scaledToDecimal } from "./price-math.js";
import type { ServiceMetrics } from "./metrics.js";
import type { AssetConfig } from "./types.js";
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

  async submitBatch(artifact: ArtifactState, intents: readonly PublishIntent[]): Promise<void> {
    if (intents.length === 0) throw new Error("Cannot submit an empty price batch");
    const client = this.createClient(artifact, this.publisherKeypair);

    const { result: latestPrices } = await client.lastprices({
      assets: intents.map((intent) => symbolicAsset(intent.assetId)),
    });
    if (latestPrices.length !== intents.length) {
      throw new Error(`Oracle returned ${latestPrices.length} latest prices for ${intents.length} batch assets`);
    }

    const eligible: PublishIntent[] = [];
    for (const [index, intent] of intents.entries()) {
      const latest = latestPrices[index];
      if (latest && latest.timestamp >= BigInt(intent.bucketTs)) {
        await this.database.markIntentState(
          intent.intentKey,
          "FAILED",
          "Oracle already has a price at this timestamp or later",
        );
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
      await this.database.markBatchIntentState(eligible.map((intent) => intent.intentKey), "FAILED", message);
      console.error(message);
      return;
    }
    const simulatedCount = tx.result.unwrap();
    if (simulatedCount !== eligible.length) {
      const message = `Oracle simulation would apply ${simulatedCount} of ${eligible.length} batch prices`;
      await this.database.markBatchIntentState(eligible.map((intent) => intent.intentKey), "FAILED", message);
      console.error(message);
      return;
    }

    const publisherAddress = this.publisherKeypair.publicKey();
    if (tx.needsNonInvokerSigningBy().includes(publisherAddress)) {
      await tx.signAuthEntries({ signAuthEntry: this.publisherKeypair });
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
    const intentKeys = eligible.map((intent) => intent.intentKey);
    await this.database.markBatchSubmitted(intentKeys, txHash, txXdr);
    let response: Awaited<ReturnType<rpc.Server["sendTransaction"]>>;
    try {
      response = await this.server.sendTransaction(transaction);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown RPC submission error";
      console.error(`Price batch submission is uncertain; it remains SUBMITTED for reconciliation: ${message}`);
      return;
    }
    if (response.status === "ERROR") {
      const message = rpcRejection(response);
      await this.database.markBatchIntentState(intentKeys, "FAILED", message);
      console.error(message);
      return;
    }
    console.info(`Submitted price batch ${eligible[0]!.bucketTs} (${eligible.length} assets) as ${txHash} (${response.status})`);
  }

  async reconcileSubmitted(): Promise<void> {
    const intents = await this.database.getSubmittedIntents();
    const first = intents[0];
    if (!first) return;
    if (!first.txHash || !first.txXdr) {
      await this.database.markIntentState(first.intentKey, "FAILED", "Submitted intent is missing its transaction hash or XDR");
      return;
    }
    const batch = intents.filter((intent) => intent.txHash === first.txHash);
    try {
      await this.reconcileBatch(batch);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown reconciliation failure";
      console.error(`Could not reconcile price batch ${first.txHash}: ${message}`);
    }
  }

  async publishPending(artifact: ArtifactState): Promise<void> {
    if (!this.assetsRegistered) return;
    if ((await this.database.getSubmittedIntents()).length > 0) return;
    const intents = await this.database.getPendingIntents();
    if (intents.length === 0) return;

    const nowSec = Math.floor(Date.now() / 1000);
    const eligible: PublishIntent[] = [];
    for (const intent of intents) {
      const asset = this.assets.find((item) => item.id === intent.assetId);
      if (!asset) {
        await this.database.markIntentState(intent.intentKey, "FAILED", `Unconfigured asset ${intent.assetId}`);
        continue;
      }
      if (nowSec - intent.sourceObservedAt > asset.maxAgeSec) {
        await this.database.markIntentState(intent.intentKey, "FAILED", "Source observations expired before publication");
        console.warn(`Skipped stale publish intent ${intent.intentKey}`);
        continue;
      }
      eligible.push(intent);
    }
    if (eligible.length === 0) return;

    const bucketTs = Math.min(...eligible.map((intent) => intent.bucketTs));
    const batch = eligible.filter((intent) => intent.bucketTs === bucketTs);
    try {
      if (batch.some((intent) => intent.attempts > 0)) this.metrics.retries += 1;
      await this.submitBatch(artifact, batch);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown batch submission error";
      console.error(`Could not publish price batch ${bucketTs}: ${message}`);
      const attempts = Math.max(...batch.map((intent) => intent.attempts));
      await this.database.markBatchIntentState(
        batch.map((intent) => intent.intentKey),
        attempts >= 4 ? "FAILED" : "EXPIRED",
        message,
      );
    }
  }

  private async reconcileBatch(batch: readonly PublishIntent[]): Promise<void> {
    const first = batch[0];
    if (!first?.txHash || !first.txXdr) throw new Error("Submitted batch is missing its transaction hash or XDR");
    if (batch.some((intent) => intent.txXdr !== first.txXdr)) {
      throw new Error(`Submitted batch ${first.txHash} contains mismatched transaction XDRs`);
    }
    const intentKeys = batch.map((intent) => intent.intentKey);
    const response = await this.server.getTransaction(first.txHash);
    if (response.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      await this.database.confirmBatchAndPrune(intentKeys);
      console.info(`Confirmed price batch (${batch.length} assets, ${first.txHash})`);
      return;
    }
    if (response.status === rpc.Api.GetTransactionStatus.FAILED) {
      await this.database.markBatchIntentState(intentKeys, "FAILED", "Price batch transaction failed on-chain");
      console.error(`Price batch transaction failed on-chain (${first.txHash})`);
      return;
    }
    if (response.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
      const nowSec = Math.floor(Date.now() / 1000);
      const staleIntent = batch.find((intent) => {
        const asset = this.assets.find((item) => item.id === intent.assetId);
        return !asset || nowSec - intent.sourceObservedAt > asset.maxAgeSec;
      });
      if (staleIntent) {
        await this.database.markBatchIntentState(
          intentKeys,
          "FAILED",
          `Source observations expired before transaction inclusion (${staleIntent.intentKey})`,
        );
        return;
      }
      const transaction = TransactionBuilder.fromXDR(first.txXdr, NETWORK_PASSPHRASE);
      this.metrics.retries += 1;
      const resend = await this.server.sendTransaction(transaction);
      if (resend.status === "ERROR") {
        const message = rpcRejection(resend);
        await this.database.markBatchIntentState(intentKeys, "FAILED", message);
        console.error(message);
      } else {
        console.info(`Resubmitted price batch ${first.txHash} (${resend.status})`);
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
