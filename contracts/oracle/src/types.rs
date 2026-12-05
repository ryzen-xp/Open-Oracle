use soroban_sdk::{contracttype, Address, Symbol};

/// SEP-40 asset identifier: a SAC-wrapped Stellar asset or an off-chain
/// symbol such as XAU, USDY.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// SEP-40 price datapoint.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// One entry of a batch price update.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceUpdate {
    pub asset: Asset,
    pub price: i128,
    pub timestamp: u64,
}
