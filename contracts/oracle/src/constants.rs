/// Fixed-point scale of stored prices; must match the service config.
pub const DECIMALS: u32 = 14;
/// Round length in seconds (bucket size for all timestamps).
pub const RESOLUTION: u32 = 300;
/// Records kept per asset; older entries are pruned on write.
pub const MAX_HISTORY: u32 = 100;
/// Contract interface version; bump on every in-place upgrade.
pub const VERSION: u32 = 2;
// shortcut: if publishing stops, history dies with it; raise when the
// publisher adds an archival sweep
pub const TTL_LEDGERS: u32 = 518400;
