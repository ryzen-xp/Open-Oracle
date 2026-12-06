use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum OracleError {
    NonPositivePrice    = 1,
    TimestampNotAligned = 2,
    AssetNotRegistered  = 3,
    // Appended in v3; do not renumber 1-3.
    Paused              = 4,
}
