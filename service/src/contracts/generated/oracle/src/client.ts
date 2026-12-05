import {Asset, PriceData, OracleError, PriceUpdate, ContractEvent} from './types.js';
import {Result, Spec, AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef} from '@stellar/stellar-sdk/contract';
import {Address, xdr} from '@stellar/stellar-sdk';

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- intentional: Client is both the typed interface and the ContractClient subclass that dispatches its methods via Proxy.
export interface Client {
  base(options?: MethodOptions): Promise<AssembledTransaction<Asset>>;
  price(args: { asset: Asset; timestamp: bigint }, options?: MethodOptions): Promise<AssembledTransaction<PriceData | null>>;
  assets(options?: MethodOptions): Promise<AssembledTransaction<Array<Asset>>>;
  prices(args: { asset: Asset; records: number }, options?: MethodOptions): Promise<AssembledTransaction<Array<PriceData> | null>>;
  upgrade(args: { new_wasm_hash: Uint8Array }, options?: MethodOptions): Promise<AssembledTransaction<void>>;
  version(options?: MethodOptions): Promise<AssembledTransaction<number>>;
  decimals(options?: MethodOptions): Promise<AssembledTransaction<number>>;
  add_asset(args: { asset: Asset }, options?: MethodOptions): Promise<AssembledTransaction<void>>;
  lastprice(args: { asset: Asset }, options?: MethodOptions): Promise<AssembledTransaction<PriceData | null>>;
  set_price(args: { asset: Asset; price: bigint; timestamp: bigint }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, OracleError>>>;
  lastprices(args: { assets: Array<Asset> }, options?: MethodOptions): Promise<AssembledTransaction<Array<PriceData | null>>>;
  resolution(options?: MethodOptions): Promise<AssembledTransaction<number>>;
  set_prices(args: { updates: Array<PriceUpdate> }, options?: MethodOptions): Promise<AssembledTransaction<Result<number, OracleError>>>;
  accept_admin(options?: MethodOptions): Promise<AssembledTransaction<void>>;
  remove_asset(args: { asset: Asset }, options?: MethodOptions): Promise<AssembledTransaction<void>>;
  set_publisher(args: { new_publisher: string | Address }, options?: MethodOptions): Promise<AssembledTransaction<void>>;
  transfer_admin(args: { new_admin: string | Address }, options?: MethodOptions): Promise<AssembledTransaction<void>>;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- intentional: Client is both the typed interface and the ContractClient subclass that dispatches its methods via Proxy.
export class Client extends ContractClient {
  constructor(public readonly options: ContractClientOptions) {
    super(
      new Spec(["AAAAAAAAAAAAAAAEYmFzZQAAAAAAAAABAAAH0AAAAAVBc3NldAAAAA==", "AAAAAAAAAAAAAAAFcHJpY2UAAAAAAAACAAAAAAAAAAVhc3NldAAAAAAAB9AAAAAFQXNzZXQAAAAAAAAAAAAACXRpbWVzdGFtcAAAAAAAAAYAAAABAAAD6AAAB9AAAAAJUHJpY2VEYXRhAAAA", "AAAAAAAAAAAAAAAGYXNzZXRzAAAAAAAAAAAAAQAAA+oAAAfQAAAABUFzc2V0AAAA", "AAAAAAAAAAAAAAAGcHJpY2VzAAAAAAACAAAAAAAAAAVhc3NldAAAAAAAB9AAAAAFQXNzZXQAAAAAAAAAAAAAB3JlY29yZHMAAAAABAAAAAEAAAPoAAAD6gAAB9AAAAAJUHJpY2VEYXRhAAAA", "AAAAAAAAAAAAAAAHdXBncmFkZQAAAAABAAAAAAAAAA1uZXdfd2FzbV9oYXNoAAAAAAAD7gAAACAAAAAA", "AAAAAAAAAAAAAAAHdmVyc2lvbgAAAAAAAAAAAQAAAAQ=", "AAAAAAAAAAAAAAAIZGVjaW1hbHMAAAAAAAAAAQAAAAQ=", "AAAAAAAAAAAAAAAJYWRkX2Fzc2V0AAAAAAAAAQAAAAAAAAAFYXNzZXQAAAAAAAfQAAAABUFzc2V0AAAAAAAAAA==", "AAAAAAAAAAAAAAAJbGFzdHByaWNlAAAAAAAAAQAAAAAAAAAFYXNzZXQAAAAAAAfQAAAABUFzc2V0AAAAAAAAAQAAA+gAAAfQAAAACVByaWNlRGF0YQAAAA==", "AAAAAAAAAAAAAAAJc2V0X3ByaWNlAAAAAAAAAwAAAAAAAAAFYXNzZXQAAAAAAAfQAAAABUFzc2V0AAAAAAAAAAAAAAVwcmljZQAAAAAAAAsAAAAAAAAACXRpbWVzdGFtcAAAAAAAAAYAAAABAAAD6QAAAAIAAAfQAAAAC09yYWNsZUVycm9yAA==", "AAAAAAAAAAAAAAAKbGFzdHByaWNlcwAAAAAAAQAAAAAAAAAGYXNzZXRzAAAAAAPqAAAH0AAAAAVBc3NldAAAAAAAAAEAAAPqAAAD6AAAB9AAAAAJUHJpY2VEYXRhAAAA", "AAAAAAAAAAAAAAAKcmVzb2x1dGlvbgAAAAAAAAAAAAEAAAAE", "AAAAAAAAAAAAAAAKc2V0X3ByaWNlcwAAAAAAAQAAAAAAAAAHdXBkYXRlcwAAAAPqAAAH0AAAAAtQcmljZVVwZGF0ZQAAAAABAAAD6QAAAAQAAAfQAAAAC09yYWNsZUVycm9yAA==", "AAAAAAAAAAAAAAAMYWNjZXB0X2FkbWluAAAAAAAAAAA=", "AAAAAAAAAAAAAAAMcmVtb3ZlX2Fzc2V0AAAAAQAAAAAAAAAFYXNzZXQAAAAAAAfQAAAABUFzc2V0AAAAAAAAAA==", "AAAAAAAAAAAAAAANX19jb25zdHJ1Y3RvcgAAAAAAAAIAAAAAAAAABWFkbWluAAAAAAAAEwAAAAAAAAAJcHVibGlzaGVyAAAAAAAAEwAAAAA=", "AAAAAAAAAAAAAAANc2V0X3B1Ymxpc2hlcgAAAAAAAAEAAAAAAAAADW5ld19wdWJsaXNoZXIAAAAAAAATAAAAAA==", "AAAAAAAAAAAAAAAOdHJhbnNmZXJfYWRtaW4AAAAAAAEAAAAAAAAACW5ld19hZG1pbgAAAAAAABMAAAAA", "AAAABAAAAAAAAAAAAAAAC09yYWNsZUVycm9yAAAAAAMAAAAAAAAAEE5vblBvc2l0aXZlUHJpY2UAAAABAAAAAAAAABNUaW1lc3RhbXBOb3RBbGlnbmVkAAAAAAIAAAAAAAAAEkFzc2V0Tm90UmVnaXN0ZXJlZAAAAAAAAw==", "AAAAAgAAAF5TRVAtNDAgYXNzZXQgaWRlbnRpZmllcjogYSBTQUMtd3JhcHBlZCBTdGVsbGFyIGFzc2V0IG9yIGFuIG9mZi1jaGFpbgpzeW1ib2wgc3VjaCBhcyBYQVUsIFVTRFkuAAAAAAAAAAAABUFzc2V0AAAAAAAAAgAAAAEAAAAAAAAAB1N0ZWxsYXIAAAAAAQAAABMAAAABAAAAAAAAAAVPdGhlcgAAAAAAAAEAAAAR", "AAAAAQAAABdTRVAtNDAgcHJpY2UgZGF0YXBvaW50LgAAAAAAAAAACVByaWNlRGF0YQAAAAAAAAIAAAAAAAAABXByaWNlAAAAAAAACwAAAAAAAAAJdGltZXN0YW1wAAAAAAAABg==", "AAAAAQAAACJPbmUgZW50cnkgb2YgYSBiYXRjaCBwcmljZSB1cGRhdGUuAAAAAAAAAAAAC1ByaWNlVXBkYXRlAAAAAAMAAAAAAAAABWFzc2V0AAAAAAAH0AAAAAVBc3NldAAAAAAAAAAAAAAFcHJpY2UAAAAAAAALAAAAAAAAAAl0aW1lc3RhbXAAAAAAAAAG", "AAAABQAAADpFbWl0dGVkIG9uY2UgcGVyIGJhdGNoIHdpdGggdGhlIG51bWJlciBvZiBhcHBsaWVkIGVudHJpZXMuAAAAAAAAAAAADEJhdGNoQXBwbGllZAAAAAEAAAANYmF0Y2hfYXBwbGllZAAAAAAAAAEAAAAAAAAABWNvdW50AAAAAAAABAAAAAAAAAAC", "AAAABQAAAIVFbWl0dGVkIG9uIGV2ZXJ5IGFjY2VwdGVkIHByaWNlIHVwZGF0ZS4gdjIgY29uc3VtZXJzIGRpc3Rpbmd1aXNoIHZlcnNpb25zCmJ5IHRoaXMgdG9waWMgbmFtZTsgZG8gbm90IGV4dGVuZCwgYWRkIGEgbmV3IGV2ZW50IGluc3RlYWQuAAAAAAAAAAAAAAxQcmljZVVwZGF0ZWQAAAABAAAADXByaWNlX3VwZGF0ZWQAAAAAAAADAAAAAAAAAAVhc3NldAAAAAAAB9AAAAAFQXNzZXQAAAAAAAAAAAAAAAAAAAl0aW1lc3RhbXAAAAAAAAAGAAAAAAAAAAAAAAAFcHJpY2UAAAAAAAALAAAAAAAAAAI=", "AAAAAgAAAD5TdG9yYWdlIGtleXMuIE5ldmVyIHJlbmFtZSwgcmVvcmRlciBvciByZXR5cGUgYWNyb3NzIHVwZ3JhZGVzLgAAAAAAAAAAAANLZXkAAAAABwAAAAAAAAAAAAAABUFkbWluAAAAAAAAAAAAAAAAAAAMUGVuZGluZ0FkbWluAAAAAAAAAAAAAAAJUHVibGlzaGVyAAAAAAAAAAAAAAAAAAAGQXNzZXRzAAAAAAABAAAAAAAAAARMYXN0AAAAAQAAB9AAAAAFQXNzZXQAAAAAAAABAAAAAAAAAAVQcmljZQAAAAAAAAIAAAfQAAAABUFzc2V0AAAAAAAABgAAAAEAAAAAAAAAB0hpc3RvcnkAAAAAAQAAB9AAAAAFQXNzZXQAAAA="]),
      options
    );
  }

   static deploy<T = Client>(args: { admin: string | Address; publisher: string | Address }, options: MethodOptions & Omit<ContractClientOptions, 'contractId'> & { salt?: Uint8Array; address?: string; } & ({ wasmHash: Uint8Array | string; format?: "hex" | "base64"; externalRef?: never; } | { externalRef: ExternalExecutableRef; wasmHash?: never; format?: never; })): Promise<AssembledTransaction<T>> {
    return ContractClient.deploy(args, options);
  }
  public readonly fromJson = {
    base : this.txFromJson<Asset>,  price : this.txFromJson<PriceData | null>,  assets : this.txFromJson<Array<Asset>>,  prices : this.txFromJson<Array<PriceData> | null>,  upgrade : this.txFromJson<void>,  version : this.txFromJson<number>,  decimals : this.txFromJson<number>,  add_asset : this.txFromJson<void>,  lastprice : this.txFromJson<PriceData | null>,  set_price : this.txFromJson<Result<null, OracleError>>,  lastprices : this.txFromJson<Array<PriceData | null>>,  resolution : this.txFromJson<number>,  set_prices : this.txFromJson<Result<number, OracleError>>,  accept_admin : this.txFromJson<void>,  remove_asset : this.txFromJson<void>,  set_publisher : this.txFromJson<void>,  transfer_admin : this.txFromJson<void>
  };

  /** @deprecated Use fromJson instead. */
  public readonly fromJSON = this.fromJson;

  /**
   * Parse a raw contract event (topics + data) into a typed {@link ContractEvent}.
   */
  parseEvent(topics: xdr.ScVal[] | string[], data: xdr.ScVal | string): ContractEvent | undefined {
    return this.spec.parseEvent(topics, data) as ContractEvent | undefined;
  }
  /**
   * Build a topics filter row for the "BatchApplied" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
   */
  batchAppliedEventFilter(): string[] {
    return this.spec.eventTopicFilter("BatchApplied");
  }
  /**
   * Build a topics filter row for the "PriceUpdated" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
   */
  priceUpdatedEventFilter(): string[] {
    return this.spec.eventTopicFilter("PriceUpdated");
  }
}