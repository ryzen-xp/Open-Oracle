/// Fixed-point scale of stored prices; must match the service config.
pub const DECIMALS: u32 = 14;
/// Round length in seconds (bucket size for all timestamps).
pub const RESOLUTION: u32 = 1800;
/// Contract interface version; bump on every in-place upgrade.
pub const VERSION: u32 = 4;

// Approximate ledger counts at ~5 s / ledger:
/// Price(asset, bucket) lives in temporary storage. ~2 days.
pub const PRICE_TTL_LEDGERS: u32 = 34_560;
/// Last(asset) lives in persistent storage. ~30 days.
pub const LAST_TTL_LEDGERS: u32 = 518_400;
/// Instance storage TTL. ~30 days; extended on every write.
pub const INSTANCE_TTL_LEDGERS: u32 = 518_400;
/// Extend instance only when below half its target to avoid per-write cost.
pub const INSTANCE_TTL_THRESHOLD: u32 = INSTANCE_TTL_LEDGERS / 2;

/// Maximum records returned by prices().
pub const MAX_RECORDS: u32 = 24;
/// Maximum RESOLUTION steps walked back when searching for a price().
pub const MAX_LOOKBACK_BUCKETS: u32 = 12;

// Kept for in-place upgrade compatibility — old data used this value.
#[allow(dead_code)]
pub const MAX_HISTORY: u32 = 100;
