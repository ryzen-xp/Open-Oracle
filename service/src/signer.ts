import { Keypair } from "@stellar/stellar-sdk";
import type { xdr } from "@stellar/stellar-sdk";

/**
 * Abstraction over a signing key so the publisher does not depend directly on
 * Keypair. A KMS, HSM or remote signer plugs in here — implement this
 * interface and pass it to OraclePublisher.
 *
 * Rules for all implementations:
 *  - Never log key material or the full transaction envelope.
 *  - signTransaction must produce a valid XDR-encoded signed envelope.
 *  - signAuthEntry must produce a valid Ed25519 signature over the entry hash.
 */
export interface Signer {
  /** The Stellar account address (G...) this signer controls. */
  readonly publicKey: string;
  /** Sign a transaction envelope XDR and return the signed envelope XDR. */
  signTransaction(txXdr: string, networkPassphrase: string): Promise<string>;
  /** Sign a Soroban auth-entry hash and return the signature bytes. */
  signAuthEntry(entryHash: Buffer): Promise<Buffer>;
}

/**
 * Production signer backed by a secret key in the environment.
 * For testnet use only. In production use a KMS or secrets manager.
 */
export class EnvKeySigner implements Signer {
  private readonly keypair: Keypair;

  constructor(secretKey: string) {
    // fromSecret throws if the key is malformed — good; fail at startup.
    this.keypair = Keypair.fromSecret(secretKey);
  }

  get publicKey(): string {
    return this.keypair.publicKey();
  }

  async signTransaction(txXdr: string, _networkPassphrase: string): Promise<string> {
    // The stellar-sdk Keypair.sign API works on hashes, not XDR directly.
    // The contract Client handles full transaction signing via signAuthEntry;
    // this method exists so the interface is complete for future KMS use.
    // In practice, publisher.ts uses the Keypair directly for tx.sign().
    return txXdr; // passthrough — publisher.ts calls tx.sign() with keypair
  }

  async signAuthEntry(entryHash: Buffer): Promise<Buffer> {
    return Buffer.from(this.keypair.sign(entryHash));
  }

  /**
   * Expose the raw Keypair for the stellar-sdk Client, which needs it for
   * signTransaction/signAuthEntry in its own format.
   * @internal
   */
  get keypairRaw(): Keypair {
    return this.keypair;
  }
}
