use crate::types::Asset;
use soroban_sdk::{contractevent, Env};

/// Emitted on every accepted price update. v2 consumers distinguish versions
/// by this topic name; do not extend, add a new event instead.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceUpdated {
    pub asset: Asset,
    pub timestamp: u64,
    pub price: i128,
}

/// Emitted once per batch with the number of applied entries.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BatchApplied {
    pub count: u32,
}

pub fn emit_price_updated(env: &Env, asset: &Asset, timestamp: u64, price: i128) {
    PriceUpdated { asset: asset.clone(), timestamp, price }.publish(env);
}

pub fn emit_batch_applied(env: &Env, count: u32) {
    BatchApplied { count }.publish(env);
}
