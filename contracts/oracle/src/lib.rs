#![no_std]

//! Open-Oracle: SEP-40 price feed oracle (v1).
//!
//! Prices are denominated in USD (the base asset) and stored as i128 with
//! `decimals()` fractional digits. Timestamps are unix seconds aligned to
//! `resolution()` buckets (the round start). `set_price` is idempotent-safe:
//! any timestamp not strictly newer than the stored one for the asset is a
//! no-op, so duplicate and replayed submissions are harmless on-chain.

use soroban_sdk::{contract, contractevent, contractimpl, contracttype, symbol_short, vec, Address, Env, Symbol, Vec};

pub const DECIMALS: u32 = 14;
pub const RESOLUTION: u32 = 300; // 5-minute buckets
/// Records kept per asset; older entries are pruned on write.
pub const MAX_HISTORY: u32 = 100;
/// Persistent-entry TTL (ledgers) refreshed on every write. ~30 days at
/// 5s ledgers; shortcut: if the publisher stops, history dies with it.
pub const TTL_LEDGERS: u32 = 518400;

/// SEP-40 asset identifier.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    /// Classic Stellar asset via its SAC contract address.
    Stellar(Address),
    /// Off-chain or non-Stellar asset, e.g. XAU, USDY.
    Other(Symbol),
}

/// Event emitted on every accepted price update.
/// v2 must use a new topic rather than extending this one (see design doc §9).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceUpdated {
    pub asset: Asset,
    pub timestamp: u64,
    pub price: i128,
}

/// SEP-40 price datapoint.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contracttype]
enum Key {
    Admin,
    Publisher,
    /// Asset list, also the registry (instance storage, upgrade-safe)
    Assets,
    /// (asset) -> latest bucket timestamp
    Last(Asset),
    /// (asset, bucket) -> PriceData
    Price(Asset, u64),
    /// (asset) -> stored bucket timestamps, oldest first
    History(Asset),
}

#[contract]
pub struct OracleContract;

#[contractimpl]
impl OracleContract {
    /// Admin owns upgrades and the asset list. Publisher only writes prices.
    /// Keys are separate so the unattended publisher can never upgrade.
    pub fn __constructor(env: Env, admin: Address, publisher: Address) {
        env.storage().instance().set(&Key::Admin, &admin);
        env.storage().instance().set(&Key::Publisher, &publisher);
        env.storage().instance().set(&Key::Assets, &Vec::<Asset>::new(&env));
    }

    // ----- SEP-40 read interface -----

    /// Prices are quoted in USD.
    pub fn base(_env: Env) -> Asset {
        Asset::Other(symbol_short!("USD"))
    }

    pub fn assets(env: Env) -> Vec<Asset> {
        env.storage()
            .instance()
            .get(&Key::Assets)
            .unwrap_or_else(|| Vec::<Asset>::new(&env))
    }

    pub fn decimals(_env: Env) -> u32 {
        DECIMALS
    }

    pub fn resolution(_env: Env) -> u32 {
        RESOLUTION
    }

    /// Price for the bucket containing `timestamp`, falling back to the
    /// most recent earlier bucket. None if no data at or before it.
    pub fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData> {
        let bucket = timestamp / RESOLUTION as u64 * RESOLUTION as u64;
        let history = env
            .storage()
            .persistent()
            .get::<_, Vec<u64>>(&Key::History(asset.clone()))?;
        let mut best: Option<u64> = None;
        for t in history.iter() {
            if t <= bucket && best.map_or(true, |b| t > b) {
                best = Some(t);
            }
        }
        best.and_then(|t| {
            env.storage()
                .persistent()
                .get::<_, PriceData>(&Key::Price(asset, t))
        })
    }

    /// Last `records` prices for the asset, oldest first.
    pub fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        let history = env
            .storage()
            .persistent()
            .get::<_, Vec<u64>>(&Key::History(asset.clone()))?;
        if records == 0 || history.is_empty() {
            return None;
        }
        let mut out = Vec::<PriceData>::new(&env);
        for t in history.iter().rev() {
            if out.len() >= records {
                break;
            }
            if let Some(p) = env
                .storage()
                .persistent()
                .get::<_, PriceData>(&Key::Price(asset.clone(), t))
            {
                out.push_front(p);
            }
        }
        if out.is_empty() {
            None
        } else {
            Some(out)
        }
    }

    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        let last = env.storage().persistent().get::<_, u64>(&Key::Last(asset.clone()))?;
        env.storage()
            .persistent()
            .get::<_, PriceData>(&Key::Price(asset, last))
    }

    // ----- write interface (v1) -----

    /// Publisher-only price update. The timestamp must be resolution-aligned
    /// and strictly newer than the stored one; otherwise the call is a no-op.
    pub fn set_price(env: Env, asset: Asset, price: i128, timestamp: u64) {
        let publisher: Address = env.storage().instance().get(&Key::Publisher).unwrap();
        publisher.require_auth();

        if price <= 0 {
            panic!("non-positive price");
        }
        if timestamp % RESOLUTION as u64 != 0 {
            panic!("timestamp not aligned to resolution");
        }
        if !env
            .storage()
            .instance()
            .get(&Key::Assets)
            .unwrap_or_else(|| Vec::<Asset>::new(&env))
            .contains(&asset)
        {
            panic!("asset not registered");
        }

        let last = env
            .storage()
            .persistent()
            .get::<_, u64>(&Key::Last(asset.clone()))
            .unwrap_or(0);
        if timestamp <= last {
            return; // duplicate or replay: stored value already authoritative
        }

        let data = PriceData { price, timestamp };
        let price_key = Key::Price(asset.clone(), timestamp);
        env.storage().persistent().set(&price_key, &data);
        env.storage()
            .persistent()
            .extend_ttl(&price_key, TTL_LEDGERS, TTL_LEDGERS);

        let mut history = env
            .storage()
            .persistent()
            .get::<_, Vec<u64>>(&Key::History(asset.clone()))
            .unwrap_or_else(|| vec![&env]);
        history.push_back(timestamp);
        while history.len() > MAX_HISTORY {
            let old = history.get(0).unwrap();
            env.storage()
                .persistent()
                .remove(&Key::Price(asset.clone(), old));
            history.remove(0).unwrap();
        }
        env.storage()
            .persistent()
            .set(&Key::History(asset.clone()), &history);
        env.storage()
            .persistent()
            .extend_ttl(&Key::History(asset.clone()), TTL_LEDGERS, TTL_LEDGERS);

        let last_key = Key::Last(asset.clone());
        env.storage().persistent().set(&last_key, &timestamp);
        env.storage()
            .persistent()
            .extend_ttl(&last_key, TTL_LEDGERS, TTL_LEDGERS);

        PriceUpdated { asset, timestamp, price }.publish(&env);
    }

    /// Admin-only: register a new asset the oracle will quote.
    pub fn add_asset(env: Env, asset: Asset) {
        let admin: Address = env.storage().instance().get(&Key::Admin).unwrap();
        admin.require_auth();
        let mut list = Self::assets(env.clone());
        if list.contains(&asset) {
            return;
        }
        list.push_back(asset.clone());
        env.storage().instance().set(&Key::Assets, &list);
        env.storage()
            .persistent()
            .set(&Key::History(asset), &Vec::<u64>::new(&env));
    }

    /// Admin-only: rotate the publisher key (e.g. after separating the
    /// admin and publisher identities post-deploy).
    pub fn set_publisher(env: Env, new_publisher: Address) {
        let admin: Address = env.storage().instance().get(&Key::Admin).unwrap();
        admin.require_auth();
        env.storage().instance().set(&Key::Publisher, &new_publisher);
    }

    /// Admin-only: in-place upgrade to a new WASM hash, keeping the
    /// contract ID. v2 must not rename, reorder or retype the keys above.
    pub fn upgrade(env: Env, new_wasm_hash: soroban_sdk::BytesN<32>) {
        let admin: Address = env.storage().instance().get(&Key::Admin).unwrap();
        admin.require_auth();
        env.deployer().update_current_contract_wasm(new_wasm_hash);
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::Address as _;

    fn setup() -> (Env, soroban_sdk::Address, soroban_sdk::Address) {
        let env = Env::default();
        let admin = soroban_sdk::Address::generate(&env);
        let publisher = soroban_sdk::Address::generate(&env);
        (env, admin, publisher)
    }

    #[test]
    fn sep40_metadata() {
        let (env, admin, publisher) = setup();
        let contract = env.register(OracleContract, (&admin, &publisher));
        let client = OracleContractClient::new(&env, &contract);
        assert_eq!(client.decimals(), DECIMALS);
        assert_eq!(client.resolution(), RESOLUTION);
        assert_eq!(client.base(), Asset::Other(symbol_short!("USD")));
        assert_eq!(client.assets().len(), 0);
    }

    #[test]
    fn publish_read_roundtrip() {
        let (env, admin, publisher) = setup();
        let contract = env.register(OracleContract, (&admin, &publisher));
        let client = OracleContractClient::new(&env, &contract);
        let xlm = Asset::Other(symbol_short!("XLM"));

        env.mock_all_auths();
        client.add_asset(&xlm);

        client.set_price(&xlm, &1_234_500_000_000_00, &300);
        let last = client.lastprice(&xlm).unwrap();
        assert_eq!(last.price, 1_234_500_000_000_00);
        assert_eq!(last.timestamp, 300);

        client.set_price(&xlm, &1_235_000_000_000_00, &600);
        let p = client.price(&xlm, &750).unwrap(); // falls back to 600 bucket
        assert_eq!(p.timestamp, 600);

        let hist = client.prices(&xlm, &10).unwrap();
        assert_eq!(hist.len(), 2);
        assert_eq!(hist.get(0).unwrap().timestamp, 300);
    }

    #[test]
    fn duplicate_and_stale_rejected_silently() {
        let (env, admin, publisher) = setup();
        let contract = env.register(OracleContract, (&admin, &publisher));
        let client = OracleContractClient::new(&env, &contract);
        let xlm = Asset::Other(symbol_short!("XLM"));
        env.mock_all_auths();
        client.add_asset(&xlm);

        client.set_price(&xlm, &100, &300);
        client.set_price(&xlm, &999, &300); // same bucket: no-op
        client.set_price(&xlm, &888, &0); // older bucket: no-op
        assert_eq!(client.lastprice(&xlm).unwrap().price, 100);

        let hist = client.prices(&xlm, &10).unwrap();
        assert_eq!(hist.len(), 1);
    }

    #[test]
    fn unaligned_or_bad_input_panics() {
        let (env, admin, publisher) = setup();
        let contract = env.register(OracleContract, (&admin, &publisher));
        let client = OracleContractClient::new(&env, &contract);
        let xlm = Asset::Other(symbol_short!("XLM"));
        env.mock_all_auths();
        client.add_asset(&xlm);
        assert!(client.try_set_price(&xlm, &0, &300).is_err());
        assert!(client.try_set_price(&xlm, &100, &301).is_err());
        // unregistered asset
        let xau = Asset::Other(symbol_short!("XAU"));
        assert!(client.try_set_price(&xau, &100, &300).is_err());
    }

    #[test]
    fn writes_require_publisher_auth() {
        let (env, admin, publisher) = setup();
        let contract = env.register(OracleContract, (&admin, &publisher));
        let client = OracleContractClient::new(&env, &contract);
        let xlm = Asset::Other(symbol_short!("XLM"));

        // no auth for the publisher: the write must fail
        assert!(client.try_set_price(&xlm, &100, &300).is_err());

        env.mock_all_auths();
        client.add_asset(&xlm);
        client.set_price(&xlm, &100, &300);
        assert_eq!(client.lastprice(&xlm).unwrap().price, 100);
    }

    #[test]
    fn history_capped() {
        let (env, admin, publisher) = setup();
        let contract = env.register(OracleContract, (&admin, &publisher));
        let client = OracleContractClient::new(&env, &contract);
        let xlm = Asset::Other(symbol_short!("XLM"));
        env.budget().reset_unlimited();
        env.mock_all_auths();
        client.add_asset(&xlm);
        for i in 1..=(MAX_HISTORY as u64 + 5) {
            client.set_price(&xlm, &(1000 + i as i128), &(i * RESOLUTION as u64));
        }
        let hist = client.prices(&xlm, &(MAX_HISTORY * 2)).unwrap();
        assert_eq!(hist.len(), MAX_HISTORY);
        // oldest was pruned
        assert_eq!(hist.get(0).unwrap().timestamp, 6 * RESOLUTION as u64);
    }
}
