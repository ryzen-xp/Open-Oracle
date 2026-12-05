#![no_std]

//! Open-Oracle: SEP-40 price feed oracle.
//!
//! Modules: `constants` (tunables), `types` (shared data types), `error`
//! (error codes), `events` (contract events), `storage` (key layout and
//! accessors), `interface` (exported trait surface), `test` (unit tests).
//! Prices are USD-denominated i128 with `DECIMALS` digits; timestamps are
//! unix seconds aligned to `RESOLUTION` buckets and monotonic per asset,
//! so duplicate or replayed writes are no-ops.

mod constants;
mod error;
mod events;
mod interface;
mod storage;
mod types;

use constants::{DECIMALS, MAX_HISTORY, RESOLUTION, TTL_LEDGERS, VERSION};
use error::OracleError;
use events::{emit_batch_applied, emit_price_updated};
use interface::{AdminControls, PriceFeed, PriceWriter};
use soroban_sdk::{contract, contractimpl, symbol_short, Address, BytesN, Env, Vec};
use storage::{
    admin, assets, clear_pending_admin, history, init, init_history, last, pending_admin,
    price_at, publisher, push_asset, put_history, put_last, put_price, remove_price, set_admin,
    set_pending_admin, set_publisher, single_update,
};
use types::{Asset, PriceData, PriceUpdate};

#[contract]
pub struct OracleContract;

#[contractimpl]
impl OracleContract {
    pub fn __constructor(env: Env, admin: Address, publisher: Address) {
        init(&env, &admin, &publisher);
    }

    pub fn version(_env: Env) -> u32 {
        VERSION
    }
}

#[contractimpl]
impl PriceFeed for OracleContract {
    fn base(_env: Env) -> Asset {
        Asset::Other(symbol_short!("USD"))
    }

    fn assets(env: Env) -> Vec<Asset> {
        storage::assets(&env)
    }

    fn decimals(_env: Env) -> u32 {
        DECIMALS
    }

    fn resolution(_env: Env) -> u32 {
        RESOLUTION
    }

    fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData> {
        let bucket = timestamp / RESOLUTION as u64 * RESOLUTION as u64;
        let stored = history(&env, &asset);
        let mut best: Option<u64> = None;
        for t in stored.iter() {
            if t <= bucket && best.map_or(true, |b| t > b) {
                best = Some(t);
            }
        }
        best.and_then(|t| price_at(&env, &asset, t))
    }

    fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        let stored = history(&env, &asset);
        if records == 0 || stored.is_empty() {
            return None;
        }
        let mut out = Vec::<PriceData>::new(&env);
        for t in stored.iter().rev() {
            if out.len() >= records {
                break;
            }
            if let Some(p) = price_at(&env, &asset, t) {
                out.push_front(p);
            }
        }
        if out.is_empty() {
            None
        } else {
            Some(out)
        }
    }

    fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        let last_bucket = last(&env, &asset);
        if last_bucket == 0 {
            return None;
        }
        price_at(&env, &asset, last_bucket)
    }

    fn lastprices(env: Env, assets: Vec<Asset>) -> Vec<Option<PriceData>> {
        let mut out = Vec::<Option<PriceData>>::new(&env);
        for a in assets.iter() {
            out.push_back(Self::lastprice(env.clone(), a));
        }
        out
    }
}

#[contractimpl]
impl PriceWriter for OracleContract {
    fn set_price(env: Env, asset: Asset, price: i128, timestamp: u64) -> Result<(), OracleError> {
        let publisher = publisher(&env);
        publisher.require_auth();
        Self::apply_updates(&env, &single_update(&env, PriceUpdate { asset, price, timestamp }))?;
        Ok(())
    }

    fn set_prices(env: Env, updates: Vec<PriceUpdate>) -> Result<u32, OracleError> {
        let publisher = publisher(&env);
        publisher.require_auth();
        if updates.len() == 0 {
            return Ok(0);
        }
        let applied = Self::apply_updates(&env, &updates)?;
        emit_batch_applied(&env, applied);
        Ok(applied)
    }
}

#[contractimpl]
impl AdminControls for OracleContract {
    fn transfer_admin(env: Env, new_admin: Address) {
        let current = admin(&env);
        current.require_auth();
        set_pending_admin(&env, &new_admin);
    }

    fn accept_admin(env: Env) {
        let pending = pending_admin(&env).expect("no pending admin");
        pending.require_auth();
        set_admin(&env, &pending);
        clear_pending_admin(&env);
    }

    fn set_publisher(env: Env, new_publisher: Address) {
        let current = admin(&env);
        current.require_auth();
        set_publisher(&env, &new_publisher);
    }

    fn add_asset(env: Env, asset: Asset) {
        let current = admin(&env);
        current.require_auth();
        let mut list = assets(&env);
        if list.contains(&asset) {
            return;
        }
        list.push_back(asset.clone());
        push_asset(&env, &list);
        init_history(&env, &asset);
    }

    fn remove_asset(env: Env, asset: Asset) {
        let current = admin(&env);
        current.require_auth();
        let mut new_list = Vec::<Asset>::new(&env);
        for a in assets(&env).iter() {
            if a != asset {
                new_list.push_back(a);
            }
        }
        push_asset(&env, &new_list);
    }

    fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        let current = admin(&env);
        current.require_auth();
        env.deployer().update_current_contract_wasm(new_wasm_hash);
    }
}

impl OracleContract {
    /// Validate everything first, then apply: a bad entry leaves state
    /// untouched. Stale or duplicate entries are skipped.
    fn apply_updates(env: &Env, updates: &Vec<PriceUpdate>) -> Result<u32, OracleError> {
        let registry = assets(env);

        for u in updates.iter() {
            if u.price <= 0 {
                return Err(OracleError::NonPositivePrice);
            }
            if u.timestamp % RESOLUTION as u64 != 0 {
                return Err(OracleError::TimestampNotAligned);
            }
            if !registry.contains(&u.asset) {
                return Err(OracleError::AssetNotRegistered);
            }
        }

        let mut applied = 0u32;
        for u in updates.iter() {
            if u.timestamp <= last(env, &u.asset) {
                continue;
            }

            let data = PriceData { price: u.price, timestamp: u.timestamp };
            put_price(env, &u.asset, u.timestamp, &data, TTL_LEDGERS);

            let mut stored = history(env, &u.asset);
            stored.push_back(u.timestamp);
            while stored.len() > MAX_HISTORY {
                let old = stored.get(0).unwrap();
                remove_price(env, &u.asset, old);
                stored.remove(0).unwrap();
            }
            put_history(env, &u.asset, &stored, TTL_LEDGERS);
            put_last(env, &u.asset, u.timestamp, TTL_LEDGERS);

            emit_price_updated(env, &u.asset, u.timestamp, u.price);
            applied += 1;
        }
        Ok(applied)
    }
}

#[cfg(test)]
mod test;
