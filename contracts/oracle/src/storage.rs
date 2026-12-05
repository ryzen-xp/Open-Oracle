use crate::types::{Asset, PriceData, PriceUpdate};
use soroban_sdk::{contracttype, vec, Address, Env, Vec};

/// Storage keys. Never rename, reorder or retype across upgrades.
#[contracttype]
pub enum Key {
    Admin,
    PendingAdmin,
    Publisher,
    Assets,
    Last(Asset),
    Price(Asset, u64),
    History(Asset),
}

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

pub fn init_history(env: &Env, asset: &Asset) {
    env.storage()
        .persistent()
        .set(&Key::History(asset.clone()), &Vec::<u64>::new(env));
}

pub fn last(env: &Env, asset: &Asset) -> u64 {
    env.storage()
        .persistent()
        .get::<_, u64>(&Key::Last(asset.clone()))
        .unwrap_or(0)
}

pub fn history(env: &Env, asset: &Asset) -> Vec<u64> {
    env.storage()
        .persistent()
        .get::<_, Vec<u64>>(&Key::History(asset.clone()))
        .unwrap_or_else(|| vec![env])
}

pub fn price_at(env: &Env, asset: &Asset, bucket: u64) -> Option<PriceData> {
    env.storage()
        .persistent()
        .get::<_, PriceData>(&Key::Price(asset.clone(), bucket))
}

pub fn put_price(env: &Env, asset: &Asset, bucket: u64, data: &PriceData, ttl: u32) {
    let key = Key::Price(asset.clone(), bucket);
    env.storage().persistent().set(&key, data);
    env.storage().persistent().extend_ttl(&key, ttl, ttl);
}

pub fn remove_price(env: &Env, asset: &Asset, bucket: u64) {
    env.storage()
        .persistent()
        .remove(&Key::Price(asset.clone(), bucket));
}

pub fn put_history(env: &Env, asset: &Asset, list: &Vec<u64>, ttl: u32) {
    let key = Key::History(asset.clone());
    env.storage().persistent().set(&key, list);
    env.storage().persistent().extend_ttl(&key, ttl, ttl);
}

pub fn put_last(env: &Env, asset: &Asset, bucket: u64, ttl: u32) {
    let key = Key::Last(asset.clone());
    env.storage().persistent().set(&key, &bucket);
    env.storage().persistent().extend_ttl(&key, ttl, ttl);
}

pub fn init(env: &Env, admin: &Address, publisher: &Address) {
    set_admin(env, admin);
    set_publisher(env, publisher);
    push_asset(env, &Vec::<Asset>::new(env));
}

/// Convenience for building a single-entry batch.
pub fn single_update(env: &Env, u: PriceUpdate) -> Vec<PriceUpdate> {
    vec![env, u]
}
