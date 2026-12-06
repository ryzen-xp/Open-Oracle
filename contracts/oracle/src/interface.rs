//! SEP-40 consumer interface plus writer and admin surfaces, exported as
//! contract functions via `#[contracttrait]`/`#[contractimpl]`.

use crate::types::{Asset, PriceData, PriceUpdate};
use soroban_sdk::{contracttrait, Address, BytesN, Env, Vec};

#[contracttrait]
pub trait PriceFeed {
    fn base(env: Env) -> Asset;
    fn assets(env: Env) -> Vec<Asset>;
    fn decimals(env: Env) -> u32;
    fn resolution(env: Env) -> u32;
    fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData>;
    fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>>;
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
    fn lastprices(env: Env, assets: Vec<Asset>) -> Vec<Option<PriceData>>;
}

#[contracttrait]
pub trait PriceWriter {
    fn set_price(env: Env, asset: Asset, price: i128, timestamp: u64) -> Result<(), crate::error::OracleError>;
    fn set_prices(env: Env, updates: Vec<PriceUpdate>) -> Result<u32, crate::error::OracleError>;
}

#[contracttrait]
pub trait AdminControls {
    fn transfer_admin(env: Env, new_admin: Address);
    fn accept_admin(env: Env);
    fn set_publisher(env: Env, new_publisher: Address);
    fn add_asset(env: Env, asset: Asset);
    fn remove_asset(env: Env, asset: Asset);
    fn upgrade(env: Env, new_wasm_hash: BytesN<32>);
    // Appended in v3.
    fn set_paused(env: Env, paused: bool);
}
