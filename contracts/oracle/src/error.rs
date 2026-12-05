use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum OracleError {
    NonPositivePrice = 1,
    TimestampNotAligned = 2,
    AssetNotRegistered = 3,
}
