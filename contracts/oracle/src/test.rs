use super::*;
use constants::{DECIMALS, MAX_RECORDS, PRICE_TTL_LEDGERS, RESOLUTION, VERSION};
use interface::{AdminControlsClient, PriceFeedClient, PriceWriterClient};
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::vec;
use types::{Asset, PriceUpdate};

struct Clients<'a> {
    feed: interface::PriceFeedClient<'a>,
    writer: interface::PriceWriterClient<'a>,
    admin: interface::AdminControlsClient<'a>,
    base: OracleContractClient<'a>,
}

fn setup() -> (Env, soroban_sdk::Address, soroban_sdk::Address, Clients<'static>) {
    let env = Env::default();
    env.mock_all_auths();
    let admin = soroban_sdk::Address::generate(&env);
    let publisher = soroban_sdk::Address::generate(&env);
    let contract = env.register(OracleContract, (&admin, &publisher));
    let clients = Clients {
        feed: interface::PriceFeedClient::new(&env, &contract),
        writer: interface::PriceWriterClient::new(&env, &contract),
        admin: interface::AdminControlsClient::new(&env, &contract),
        base: OracleContractClient::new(&env, &contract),
    };
    (env, admin, publisher, clients)
}

fn xlm() -> Asset {
    Asset::Other(symbol_short!("XLM"))
}

fn usdc() -> Asset {
    Asset::Other(symbol_short!("USDC"))
}

#[test]
fn sep40_metadata() {
    let (_env, _admin, _pub, c) = setup();
    assert_eq!(c.feed.decimals(), DECIMALS);
    assert_eq!(c.feed.resolution(), RESOLUTION);
    assert_eq!(c.feed.base(), Asset::Other(symbol_short!("USD")));
    assert_eq!(c.feed.assets().len(), 0);
    assert_eq!(c.base.version(), VERSION);
}

#[test]
fn publish_read_roundtrip() {
    let (_env, _admin, _pub, c) = setup();
    let x = xlm();
    c.admin.add_asset(&x);

    c.writer.set_price(&x, &1_234_500_000_000_00, &300);
    let last = c.feed.lastprice(&x).unwrap();
    assert_eq!(last.price, 1_234_500_000_000_00);
    assert_eq!(last.timestamp, 300);

    c.writer.set_price(&x, &1_235_000_000_000_00, &600);
    let p = c.feed.price(&x, &750).unwrap(); // aligned to 600, found directly
    assert_eq!(p.timestamp, 600);

    // Before any data: no Last yet for a fresh asset — price() returns None
    let fresh = Asset::Other(symbol_short!("FRSH"));
    c.admin.add_asset(&fresh);
    assert!(c.feed.price(&fresh, &300).is_none());
    assert!(c.feed.lastprice(&fresh).is_none());
}

#[test]
fn prices_walk_back_with_gaps() {
    // Write at t=300, t=900 (gap at 600) then ask for 3 records.
    let (_env, _admin, _pub, c) = setup();
    let x = xlm();
    c.admin.add_asset(&x);
    c.writer.set_price(&x, &100, &300);
    c.writer.set_price(&x, &200, &900);

    let hist = c.feed.prices(&x, &3).unwrap();
    // Should return both entries even with the gap, oldest first.
    assert_eq!(hist.len(), 2);
    assert_eq!(hist.get(0).unwrap().timestamp, 300);
    assert_eq!(hist.get(1).unwrap().timestamp, 900);
}

#[test]
fn prices_capped_at_max_records() {
    let (env, _admin, _pub, c) = setup();
    env.cost_estimate().budget().reset_unlimited();
    let x = xlm();
    c.admin.add_asset(&x);
    // Write MAX_RECORDS + 5 entries, all sequential.
    for i in 1..=(MAX_RECORDS + 5) {
        c.writer.set_price(&x, &(i as i128 * 100), &(i as u64 * RESOLUTION as u64));
    }
    let hist = c.feed.prices(&x, &(MAX_RECORDS * 2)).unwrap();
    assert_eq!(hist.len(), MAX_RECORDS);
    // Most-recent MAX_RECORDS entries should be returned.
    let first = hist.get(0).unwrap();
    assert_eq!(first.timestamp, 6 * RESOLUTION as u64); // oldest of the returned window
}

#[test]
fn price_lookback_across_gap() {
    // After an expired bucket, price() should walk back and find an older one.
    let (_env, _admin, _pub, c) = setup();
    let x = xlm();
    c.admin.add_asset(&x);
    c.writer.set_price(&x, &500, &300);
    // Request timestamp 1200: 300 is 3 steps back, within MAX_LOOKBACK_BUCKETS.
    let found = c.feed.price(&x, &1200).unwrap();
    assert_eq!(found.timestamp, 300);
}

#[test]
fn temp_price_expiry_does_not_allow_stale_rewrite() {
    // After a Price entry expires, lastprice returns None but Last still
    // blocks a stale rewrite (timestamp <= Last is skipped silently).
    let (env, _admin, _pub, c) = setup();
    env.cost_estimate().budget().reset_unlimited();
    let x = xlm();
    c.admin.add_asset(&x);
    c.writer.set_price(&x, &100, &300);

    // Advance ledger past PRICE_TTL so the temporary entry expires.
    env.ledger().with_mut(|li| {
        li.sequence_number += PRICE_TTL_LEDGERS + 1;
    });

    // The temp Price is gone; lastprice returns None.
    assert!(c.feed.lastprice(&x).is_none());

    // But Last(asset) still records ts=300, so a write at ts=300 is skipped.
    c.writer.set_price(&x, &999, &300); // returns () — no panic means no error
    assert!(c.feed.lastprice(&x).is_none()); // still None; the write was skipped

    // A newer write succeeds.
    c.writer.set_price(&x, &999, &600);
    assert_eq!(c.feed.lastprice(&x).unwrap().price, 999);
}

#[test]
fn pause_blocks_writes_and_unpause_restores() {
    let (_env, _admin, _pub, c) = setup();
    let x = xlm();
    c.admin.add_asset(&x);

    c.admin.set_paused(&true);
    assert_eq!(
        c.writer.try_set_price(&x, &100, &300),
        Err(Ok(error::OracleError::Paused))
    );
    let empty: Vec<PriceUpdate> = Vec::new(&_env);
    // empty batch is accepted even when paused (early return before pause check)
    // — but a non-empty batch is rejected.
    let batch = vec![&_env, PriceUpdate { asset: x.clone(), price: 100, timestamp: 300 }];
    assert_eq!(
        c.writer.try_set_prices(&batch),
        Err(Ok(error::OracleError::Paused))
    );
    // empty batch returns Ok(0) regardless of pause state
    assert_eq!(c.writer.set_prices(&empty), 0);

    c.admin.set_paused(&false);
    c.writer.set_price(&x, &100, &300);
    assert_eq!(c.feed.lastprice(&x).unwrap().price, 100);
}

#[test]
fn batch_update_and_batch_read() {
    let (env, _admin, _pub, c) = setup();
    let x = xlm();
    let u = usdc();
    c.admin.add_asset(&x);
    c.admin.add_asset(&u);

    let batch = vec![
        &env,
        PriceUpdate { asset: x.clone(), price: 100, timestamp: 300 },
        PriceUpdate { asset: u.clone(), price: 200, timestamp: 300 },
    ];
    assert_eq!(c.writer.set_prices(&batch), 2);

    let batch2 = vec![
        &env,
        PriceUpdate { asset: x.clone(), price: 999, timestamp: 300 }, // same bucket: skipped
        PriceUpdate { asset: x.clone(), price: 101, timestamp: 600 },
        PriceUpdate { asset: u.clone(), price: 201, timestamp: 600 },
    ];
    assert_eq!(c.writer.set_prices(&batch2), 2);

    let got = c.feed.lastprices(&vec![&env, x.clone(), u.clone()]);
    assert_eq!(got.len(), 2);
    assert_eq!(got.get(0).unwrap().unwrap().price, 101);
    assert_eq!(got.get(1).unwrap().unwrap().price, 201);
}

#[test]
fn batch_is_atomic_on_bad_entry() {
    let (env, _admin, _pub, c) = setup();
    let x = xlm();
    let u = usdc();
    c.admin.add_asset(&x);
    let batch = vec![
        &env,
        PriceUpdate { asset: x.clone(), price: 100, timestamp: 300 },
        PriceUpdate { asset: u.clone(), price: 200, timestamp: 300 }, // usdc not registered
    ];
    assert!(c.writer.try_set_prices(&batch).is_err());
    assert!(c.feed.lastprice(&x).is_none()); // nothing was written
}

#[test]
fn empty_batch_is_ok() {
    let (env, _admin, _pub, c) = setup();
    let empty: Vec<PriceUpdate> = Vec::new(&env);
    assert_eq!(c.writer.set_prices(&empty), 0);
}

#[test]
fn error_codes() {
    let (env, _admin, _pub, c) = setup();
    let x = xlm();
    c.admin.add_asset(&x);
    let unregistered = Asset::Other(symbol_short!("XAU"));

    let bad_price = vec![&env, PriceUpdate { asset: x.clone(), price: 0, timestamp: 300 }];
    assert_eq!(
        c.writer.try_set_prices(&bad_price),
        Err(Ok(error::OracleError::NonPositivePrice))
    );
    let unaligned = vec![&env, PriceUpdate { asset: x.clone(), price: 100, timestamp: 301 }];
    assert_eq!(
        c.writer.try_set_prices(&unaligned),
        Err(Ok(error::OracleError::TimestampNotAligned))
    );
    let bad_asset = vec![&env, PriceUpdate { asset: unregistered, price: 100, timestamp: 300 }];
    assert_eq!(
        c.writer.try_set_prices(&bad_asset),
        Err(Ok(error::OracleError::AssetNotRegistered))
    );
    // Paused = 4, confirmed by numeric value
    assert_eq!(error::OracleError::Paused as u32, 4);
}

#[test]
fn duplicate_and_stale_skipped() {
    let (_env, _admin, _pub, c) = setup();
    let x = xlm();
    c.admin.add_asset(&x);

    c.writer.set_price(&x, &100, &300);
    c.writer.set_price(&x, &999, &300); // same bucket: skipped
    c.writer.set_price(&x, &888, &0);   // older bucket: skipped
    assert_eq!(c.feed.lastprice(&x).unwrap().price, 100);
    // prices() should still return exactly 1 entry
    assert_eq!(c.feed.prices(&x, &10).unwrap().len(), 1);
}

#[test]
fn admin_two_step_rotation() {
    let (env, _admin, _pub, c) = setup();
    let new_admin = soroban_sdk::Address::generate(&env);
    let contract = c.base.address.clone();

    // Proposal alone does not change admin.
    c.admin.transfer_admin(&new_admin);
    let old: soroban_sdk::Address =
        env.as_contract(&contract, || storage::admin(&env));
    assert_ne!(old, new_admin);

    c.admin.accept_admin();
    let now: soroban_sdk::Address =
        env.as_contract(&contract, || storage::admin(&env));
    assert_eq!(now, new_admin);
}

#[test]
fn publisher_rotation() {
    let (env, _admin, _pub, c) = setup();
    let new_pub = soroban_sdk::Address::generate(&env);
    c.admin.set_publisher(&new_pub);
    let contract = c.base.address.clone();
    let got: soroban_sdk::Address =
        env.as_contract(&contract, || storage::publisher(&env));
    assert_eq!(got, new_pub);
}

#[test]
fn asset_add_remove() {
    let (_env, _admin, _pub, c) = setup();
    let x = xlm();
    let u = usdc();
    c.admin.add_asset(&x);
    c.admin.add_asset(&u);
    c.admin.add_asset(&x.clone()); // idempotent
    assert_eq!(c.feed.assets().len(), 2);

    c.admin.remove_asset(&u);
    let list = c.feed.assets();
    assert_eq!(list.len(), 1);
    assert!(list.contains(&x));

    // Removed asset can no longer be written.
    assert!(c.writer.try_set_price(&u, &100, &300).is_err());
}

#[test]
fn writes_require_publisher_auth() {
    let env = Env::default();
    let admin = soroban_sdk::Address::generate(&env);
    let publisher = soroban_sdk::Address::generate(&env);
    let contract = env.register(OracleContract, (&admin, &publisher));
    let feed = PriceFeedClient::new(&env, &contract);
    let writer = PriceWriterClient::new(&env, &contract);
    let admin_c = AdminControlsClient::new(&env, &contract);
    let x = xlm();

    // No auth context: both admin and publisher calls must fail.
    assert!(admin_c.try_add_asset(&x).is_err());
    assert!(writer.try_set_price(&x, &100, &300).is_err());

    env.mock_all_auths();
    admin_c.add_asset(&x);
    writer.set_price(&x, &100, &300);
    assert_eq!(feed.lastprice(&x).unwrap().price, 100);
}
