use super::*;
use constants::{DECIMALS, MAX_HISTORY, RESOLUTION, VERSION};
use interface::{AdminControlsClient, PriceFeedClient, PriceWriterClient};
use soroban_sdk::testutils::Address as _;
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
    let p = c.feed.price(&x, &750).unwrap(); // falls back to the 600 bucket
    assert_eq!(p.timestamp, 600);

    let hist = c.feed.prices(&x, &10).unwrap();
    assert_eq!(hist.len(), 2);
    assert_eq!(hist.get(0).unwrap().timestamp, 300);

    assert!(c.feed.price(&x, &299).is_none()); // before any data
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
}

#[test]
fn duplicate_and_stale_skipped() {
    let (_env, _admin, _pub, c) = setup();
    let x = xlm();
    c.admin.add_asset(&x);

    c.writer.set_price(&x, &100, &300);
    c.writer.set_price(&x, &999, &300); // same bucket: skipped
    c.writer.set_price(&x, &888, &0); // older bucket: skipped
    assert_eq!(c.feed.lastprice(&x).unwrap().price, 100);
    assert_eq!(c.feed.prices(&x, &10).unwrap().len(), 1);
}

#[test]
fn admin_two_step_rotation() {
    let (env, _admin, _pub, c) = setup();
    let new_admin = soroban_sdk::Address::generate(&env);

    let contract = c.base.address.clone();

    // proposal alone does not change admin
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
    let _ = &env;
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

    // removed asset can no longer be written
    assert!(c.writer.try_set_price(&u, &100, &300).is_err());
}

#[test]
fn history_capped() {
    let (env, _admin, _pub, c) = setup();
    env.cost_estimate().budget().reset_unlimited();
    let x = xlm();
    c.admin.add_asset(&x);
    for i in 1..=(MAX_HISTORY as u64 + 5) {
        c.writer.set_price(&x, &(1000 + i as i128), &(i * RESOLUTION as u64));
    }
    let hist = c.feed.prices(&x, &(MAX_HISTORY * 2)).unwrap();
    assert_eq!(hist.len(), MAX_HISTORY);
    assert_eq!(hist.get(0).unwrap().timestamp, 6 * RESOLUTION as u64);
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

    // no auth context at all: both admin and publisher calls must fail
    assert!(admin_c.try_add_asset(&x).is_err());
    assert!(writer.try_set_price(&x, &100, &300).is_err());

    env.mock_all_auths();
    admin_c.add_asset(&x);
    writer.set_price(&x, &100, &300);
    assert_eq!(feed.lastprice(&x).unwrap().price, 100);
}
