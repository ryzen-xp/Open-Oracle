#![no_std]

//! Open-Oracle v3: SEP-40 price feed oracle.
//!
//! v3 changes vs v2:
//! - Price(asset, bucket) uses temporary storage (~2 days TTL) instead of
//!   persistent; Last(asset) stays persistent as the monotonic guard.
//! - History vec removed from all write paths; Key::History preserved for
//!   in-place upgrade compatibility with any existing stored data.
//! - prices() / price() walk back in RESOLUTION steps without reading a
//!   history vec.
//! - Instance TTL is extended on every write path.
//! - Admin-only pause gate added (OracleError::Paused = 4).

mod constants;
mod error;
mod events;
mod interface;
mod storage;
mod types;

use constants::{DECIMALS, MAX_LOOKBACK_BUCKETS, MAX_RECORDS, RESOLUTION, VERSION};
use error::OracleError;
use events::{emit_batch_applied, emit_price_updated};
use interface::{AdminControls, PriceFeed, PriceWriter};
use soroban_sdk::{contract, contractimpl, symbol_short, Address, BytesN, Env, Vec};
use storage::{
    admin, assets, clear_pending_admin, extend_instance_ttl, init, is_paused, last,
    pending_admin, price_at, publisher, push_asset, put_last, put_price, set_admin,
    set_paused as storage_set_paused, set_pending_admin, set_publisher, single_update,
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
        // Align the requested timestamp to its bucket, then walk back up to
        // MAX_LOOKBACK_BUCKETS rounds to find the closest available price.
        let resolution = RESOLUTION as u64;
        let bucket = timestamp / resolution * resolution;
        let first_last = last(&env, &asset);
        if first_last == 0 {
            return None; // no data ever published for this asset
        }
        for step in 0..MAX_LOOKBACK_BUCKETS {
            let candidate = bucket.saturating_sub(step as u64 * resolution);
            if candidate == 0 {
                break;
            }
            if let Some(p) = price_at(&env, &asset, candidate) {
                return Some(p);
            }
        }
        None
    }

    fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        if records == 0 {
            return None;
        }
        let cap = records.min(MAX_RECORDS);
        let last_bucket = last(&env, &asset);
        if last_bucket == 0 {
            return None;
        }
        let resolution = RESOLUTION as u64;
        // Walk back from the most-recent bucket, collecting entries.
        // We read at most cap * 2 buckets to handle sparse data, but only
        // return up to cap entries.
        let max_walk = cap as u64 * 2;
        let mut out = Vec::<PriceData>::new(&env);
        let mut bucket = last_bucket;
        let mut steps = 0u64;
        while steps < max_walk && out.len() < cap {
            if let Some(p) = price_at(&env, &asset, bucket) {
                out.push_front(p);
            }
            if bucket < resolution {
                break;
            }
            bucket -= resolution;
            steps += 1;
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
        if is_paused(&env) {
            return Err(OracleError::Paused);
        }
        let p = publisher(&env);
        p.require_auth();
        Self::apply_updates(&env, &single_update(&env, PriceUpdate { asset, price, timestamp }))?;
        Ok(())
    }

    fn set_prices(env: Env, updates: Vec<PriceUpdate>) -> Result<u32, OracleError> {
        if updates.len() == 0 {
            return Ok(0);
        }
        if is_paused(&env) {
            return Err(OracleError::Paused);
        }
        let p = publisher(&env);
        p.require_auth();
        let applied = Self::apply_updates(&env, &updates)?;
        emit_batch_applied(&env, applied);
        Ok(applied)
    }
}

#[contractimpl]
impl AdminControls for OracleContract {
    fn transfer_admin(env: Env, new_admin: Address) {
        admin(&env).require_auth();
        set_pending_admin(&env, &new_admin);
        extend_instance_ttl(&env);
    }

    fn accept_admin(env: Env) {
        let pending = pending_admin(&env).expect("no pending admin");
        pending.require_auth();
        set_admin(&env, &pending);
        clear_pending_admin(&env);
        extend_instance_ttl(&env);
    }

    fn set_publisher(env: Env, new_publisher: Address) {
        admin(&env).require_auth();
        set_publisher(&env, &new_publisher);
        extend_instance_ttl(&env);
    }

    fn add_asset(env: Env, asset: Asset) {
        admin(&env).require_auth();
        let mut list = assets(&env);
        if list.contains(&asset) {
            return;
        }
        list.push_back(asset.clone());
        push_asset(&env, &list);
        // No history initialisation in v3.
        extend_instance_ttl(&env);
    }

    fn remove_asset(env: Env, asset: Asset) {
        admin(&env).require_auth();
        let mut new_list = Vec::<Asset>::new(&env);
        for a in assets(&env).iter() {
            if a != asset {
                new_list.push_back(a);
            }
        }
        push_asset(&env, &new_list);
        extend_instance_ttl(&env);
    }

    fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        admin(&env).require_auth();
        env.deployer().update_current_contract_wasm(new_wasm_hash);
    }

    fn set_paused(env: Env, paused: bool) {
        admin(&env).require_auth();
        storage_set_paused(&env, paused);
        extend_instance_ttl(&env);
    }
}

impl OracleContract {
    /// Validate everything first, then apply — a bad entry leaves state
    /// untouched. Stale or duplicate entries (timestamp ≤ Last) are skipped
    /// silently, which makes duplicate and replayed submissions harmless.
    fn apply_updates(env: &Env, updates: &Vec<PriceUpdate>) -> Result<u32, OracleError> {
        let registry = assets(env);

        // Validate all entries before writing any (atomic batch semantics).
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
                continue; // stale or duplicate: skip silently
            }
            let data = PriceData { price: u.price, timestamp: u.timestamp };
            put_price(env, &u.asset, u.timestamp, &data);
            put_last(env, &u.asset, u.timestamp);
            emit_price_updated(env, &u.asset, u.timestamp, u.price);
            applied += 1;
        }

        if applied > 0 {
            extend_instance_ttl(env);
        }

        Ok(applied)
    }
}

#[cfg(test)]
mod test;
