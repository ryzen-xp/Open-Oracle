

    /**
 * Error Enum: OracleError
 */
export const OracleError = {
  1 : { message: "NonPositivePrice" },
  2 : { message: "TimestampNotAligned" },
  3 : { message: "AssetNotRegistered" }
}

export interface OracleError {
  message: string;
}

/**
 * SEP-40 asset identifier: a SAC-wrapped Stellar asset or an off-chain
 * symbol such as XAU, USDY.
 */
 export type Asset =
  { tag: "Stellar"; values: readonly [string] } |
  { tag: "Other"; values: readonly [string] };

/**
 * SEP-40 price datapoint.
 */
export interface PriceData {
  price: bigint;
  timestamp: bigint;
}

/**
 * One entry of a batch price update.
 */
export interface PriceUpdate {
  asset: Asset;
  price: bigint;
  timestamp: bigint;
}

/**
 * Emitted once per batch with the number of applied entries.
 */
export interface BatchAppliedEvent {
  name: "BatchApplied";
  data: {
    count?: number;
  };
}

/**
 * Emitted on every accepted price update. v2 consumers distinguish versions
 * by this topic name; do not extend, add a new event instead.
 */
export interface PriceUpdatedEvent {
  name: "PriceUpdated";
  data: {
    asset?: Asset;
    timestamp?: bigint;
    price?: bigint;
  };
}

/**
 * Storage keys. Never rename, reorder or retype across upgrades.
 */
 export type Key =
  { tag: "Admin"; values: void } |
  { tag: "PendingAdmin"; values: void } |
  { tag: "Publisher"; values: void } |
  { tag: "Assets"; values: void } |
  { tag: "Last"; values: readonly [Asset] } |
  { tag: "Price"; values: readonly [Asset, bigint] } |
  { tag: "History"; values: readonly [Asset] };
    export type ContractEvent = BatchAppliedEvent | PriceUpdatedEvent;
    