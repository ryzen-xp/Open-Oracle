import { watch, type FSWatcher } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

export interface OracleArtifact {
  contractId: string;
  wasmHash: string;
  deployedAt: string;
}

export interface ArtifactState extends OracleArtifact {
  network: "testnet";
}

export type ArtifactChange = "initial" | "unchanged" | "upgrade" | "redeploy" | "rollback";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export async function readOracleArtifact(filePath: string): Promise<ArtifactState> {
  const parsed: unknown = JSON.parse(await readFile(filePath, "utf8"));
  if (!isRecord(parsed) || !isRecord(parsed.networks)) throw new Error("Caatinga artifact has no networks object");
  const network = parsed.networks.testnet;
  if (!isRecord(network) || !isRecord(network.contracts)) throw new Error("Caatinga artifact has no testnet contracts");
  const oracle = network.contracts.oracle;
  if (!isRecord(oracle)) throw new Error("Caatinga artifact has no testnet oracle contract");
  if (typeof oracle.contractId !== "string" || !/^C[A-Z2-7]{55}$/.test(oracle.contractId)) {
    throw new Error("Caatinga oracle contractId is invalid");
  }
  if (typeof oracle.wasmHash !== "string" || !/^[a-fA-F0-9]{64}$/.test(oracle.wasmHash)) {
    throw new Error("Caatinga oracle wasmHash is invalid");
  }
  if (typeof oracle.deployedAt !== "string" || !Number.isFinite(Date.parse(oracle.deployedAt))) {
    throw new Error("Caatinga oracle deployedAt is invalid");
  }
  return {
    network: "testnet",
    contractId: oracle.contractId,
    wasmHash: oracle.wasmHash.toLowerCase(),
    deployedAt: oracle.deployedAt,
  };
}

export function classifyArtifactChange(
  previous: ArtifactState | null,
  next: ArtifactState,
  knownContracts: ReadonlySet<string>,
): ArtifactChange {
  if (previous === null) return "initial";
  if (previous.contractId === next.contractId && previous.wasmHash === next.wasmHash) return "unchanged";
  if (previous.contractId === next.contractId) return "upgrade";
  if (knownContracts.has(next.contractId)) return "rollback";
  return "redeploy";
}

export class ArtifactWatcher {
  private current: ArtifactState;
  private readonly knownContracts = new Set<string>();
  private fileWatcher: FSWatcher | null = null;
  private debounce: NodeJS.Timeout | null = null;

  private constructor(
    private readonly filePath: string,
    initial: ArtifactState,
    private readonly onChange: (artifact: ArtifactState, change: ArtifactChange) => Promise<void>,
  ) {
    this.current = initial;
    this.knownContracts.add(initial.contractId);
  }

  static async create(
    filePath: string,
    onChange: (artifact: ArtifactState, change: ArtifactChange) => Promise<void>,
  ): Promise<ArtifactWatcher> {
    const absolutePath = path.resolve(filePath);
    const initial = await readOracleArtifact(absolutePath);
    return new ArtifactWatcher(absolutePath, initial, onChange);
  }

  get state(): ArtifactState {
    return this.current;
  }

  start(): void {
    if (this.fileWatcher) return;
    this.fileWatcher = watch(path.dirname(this.filePath), (eventType, filename) => {
      if (filename && filename.toString() !== path.basename(this.filePath)) return;
      if (eventType !== "change" && eventType !== "rename") return;
      if (this.debounce) clearTimeout(this.debounce);
      this.debounce = setTimeout(() => {
        void this.reload().catch((error: unknown) => {
          const message = error instanceof Error ? error.message : "Unknown artifact watcher failure";
          console.error(`Caatinga artifact update processing failed: ${message}`);
        });
      }, 150);
    });
    this.fileWatcher.on("error", (error) => {
      console.error(`Caatinga artifact watcher error: ${error.message}`);
    });
  }

  async close(): Promise<void> {
    if (this.debounce) clearTimeout(this.debounce);
    this.fileWatcher?.close();
    this.fileWatcher = null;
  }

  private async reload(): Promise<void> {
    const next = await readOracleArtifact(this.filePath);
    const change = classifyArtifactChange(this.current, next, this.knownContracts);
    if (change === "unchanged") return;
    this.current = next;
    this.knownContracts.add(next.contractId);
    console.info(`Caatinga oracle artifact updated (${change}): ${next.contractId} ${next.wasmHash}`);
    await this.onChange(next, change);
  }
}
