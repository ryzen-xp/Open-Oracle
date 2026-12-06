use crate::constants::{
    INSTANCE_TTL_LEDGERS, INSTANCE_TTL_THRESHOLD, LAST_TTL_LEDGERS, PRICE_TTL_LEDGERS,
};
use crate::types::{Asset, PriceData, PriceUpdate};
use soroban_sdk::{contracttype, vec, Address, Env, Vec};

/// Storage keys.
///
/// NEVER rename, reorder or retype existing variants across upgrades — that
/// would corrupt stored data. Only append new variants at the end.
#[contracttype]
pub enum Key {
    Admin,          // instance
    PendingAdmin,   // instance
    Publisher,      // instance
    Assets,         // instance
    Last(Asset),    // persistent — monotonic guard, ~30 days TTL
    Price(Asset, u64), // temporary — expires ~2 days after write
    History(Asset), // persistent — UNUSED in v3; kept so old data stays decodable
    Paused,         // instance — appended in v3
}

// ── instance helpers ───────────────────────────────────────────────────────

pub fn admin(env: &Env) -> Address {
    env.storage().instance().get(&Key::Admin).unwrap()
}

pub fn set_admin(env: &Env, admin: &Address) {
    env.storage().instance().set(&Key::Admin, admin);
}

pub fn pending_admin(env: &Env) -> Option<Address> {
    env.storage().instance().get(&Key::PendingAdmin)
}

pub fn set_pending_admin(env: &Env, pending: &Address) {
    env.storage().instance().set(&Key::PendingAdmin, pending);
}

pub fn clear_pending_admin(env: &Env) {
    env.storage().instance().remove(&Key::PendingAdmin);
}

pub fn publisher(env: &Env) -> Address {
    env.storage().instance().get(&Key::Publisher).unwrap()
}

pub fn set_publisher(env: &Env, publisher: &Address) {
    env.storage().instance().set(&Key::Publisher, publisher);
}

pub fn assets(env: &Env) -> Vec<Asset> {
    env.storage()
        .instance()
        .get(&Key::Assets)
        .unwrap_or_else(|| Vec::<Asset>::new(env))
}

pub fn push_asset(env: &Env, list: &Vec<Asset>) {
    env.storage().instance().set(&Key::Assets, list);
}

pub fn is_paused(env: &Env) -> bool {
    env.storage()
        .instance()
        .get::<_, bool>(&Key::Paused)
        .unwrap_or(false)
}

pub fn set_paused(env: &Env, paused: bool) {
    env.storage().instance().set(&Key::Paused, &paused);
}

/// Extend instance TTL only when it has fallen below the threshold, so writes
/// do not pay the extend cost on every call.
pub fn extend_instance_ttl(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_LEDGERS);
}

// ── persistent helpers ─────────────────────────────────────────────────────

pub fn last(env: &Env, asset: &Asset) -> u64 {
    env.storage()
        .persistent()
        .get::<_, u64>(&Key::Last(asset.clone()))
        .unwrap_or(0)
}

pub fn put_last(env: &Env, asset: &Asset, bucket: u64) {
    let key = Key::Last(asset.clone());
    env.storage().persistent().set(&key, &bucket);
    env.storage()
        .persistent()
        .extend_ttl(&key, LAST_TTL_LEDGERS, LAST_TTL_LEDGERS);
}

// ── temporary helpers ──────────────────────────────────────────────────────

pub fn price_at(env: &Env, asset: &Asset, bucket: u64) -> Option<PriceData> {
    env.storage()
        .temporary()
        .get::<_, PriceData>(&Key::Price(asset.clone(), bucket))
}

pub fn put_price(env: &Env, asset: &Asset, bucket: u64, data: &PriceData) {
    let key = Key::Price(asset.clone(), bucket);
    env.storage().temporary().set(&key, data);
    env.storage()
        .temporary()
        .extend_ttl(&key, PRICE_TTL_LEDGERS, PRICE_TTL_LEDGERS);
}

// ── init ───────────────────────────────────────────────────────────────────

pub fn init(env: &Env, admin: &Address, publisher: &Address) {
    set_admin(env, admin);
    set_publisher(env, publisher);
    push_asset(env, &Vec::<Asset>::new(env));
}

/// Convenience for building a single-entry batch.
pub fn single_update(env: &Env, u: PriceUpdate) -> Vec<PriceUpdate> {
    vec![env, u]
}
