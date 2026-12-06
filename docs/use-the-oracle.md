# Using the Open Oracle in Your Soroban Contract

This guide shows how to read RWA price data published by Open Oracle from any Soroban smart contract on Stellar testnet.

**Live oracle contract ID (testnet):**

```
CBXYFB5XSDRDRMZ5MBICL226IYUZEFSJI6QVS527ZT2JXYQJU6GYJ4RW
```

> Always read the current contract ID from `caatinga.artifacts.json` or `GET /health`. If the oracle is redeployed by Caatinga, the ID changes.

---

## How prices are stored

The oracle stores prices as integers scaled by `10^decimals`. Call `decimals()` once to read the scale — currently `14`, meaning a price of `1.00000000000000 USD` is stored as `100000000000000`.

Prices are written in five-minute time buckets aligned to UTC. The `timestamp` field on `PriceData` is the bucket start (unix seconds), not the publish time.

---

## Step 1 — Declare the oracle interface in your contract

The oracle types (`Asset`, `PriceData`) are plain `soroban_sdk` contract types. You declare a client interface inline; you do not need to depend on the oracle crate.

```rust
use soroban_sdk::{contracttype, Address, Env, Symbol};

#[contracttype]
#[derive(Clone)]
pub struct PriceData {
    pub price: i128,       // price × 10^decimals
    pub timestamp: u64,    // unix seconds of the round bucket
}

#[contracttype]
#[derive(Clone)]
pub enum Asset {
    Stellar(Address),   // SAC-wrapped Stellar asset by address
    Other(Symbol),      // off-chain symbol, e.g. "USDY"
}

mod oracle_interface {
    use soroban_sdk::{contractclient, Env, Vec};
    use super::{Asset, PriceData};

    #[contractclient(name = "OracleClient")]
    pub trait PriceFeed {
        fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
        fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData>;
        fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>>;
        fn lastprices(env: Env, assets: Vec<Asset>) -> Vec<Option<PriceData>>;
        fn decimals(env: Env) -> u32;
        fn resolution(env: Env) -> u32;  // round length in seconds (300)
        fn assets(env: Env) -> Vec<Asset>;
    }
}
```

---

## Step 2 — Read the latest price

```rust
use soroban_sdk::{contract, contractimpl, symbol_short, Address, Env, Symbol};

#[contract]
pub struct MyContract;

#[contractimpl]
impl MyContract {
    /// Returns the latest USDY price scaled by 10^14.
    /// Returns None if no price has been published yet.
    pub fn get_usdy_price(env: Env, oracle_id: Address) -> Option<i128> {
        let client = oracle_interface::OracleClient::new(&env, &oracle_id);
        let asset = Asset::Other(Symbol::new(&env, "USDY"));
        client.lastprice(&asset).map(|p| p.price)
    }
}
```

**Always validate the timestamp.** The oracle does not expire prices on-chain, so a stale price from a stopped service would still appear. Check the round timestamp against `env.ledger().timestamp()`:

```rust
pub fn get_usdy_price_checked(env: Env, oracle_id: Address) -> i128 {
    let client = oracle_interface::OracleClient::new(&env, &oracle_id);
    let asset = Asset::Other(Symbol::new(&env, "USDY"));

    let p = client.lastprice(&asset).expect("no price available");

    let max_age_sec: u64 = 900; // 15 minutes — tune to your use case
    let now = env.ledger().timestamp();
    assert!(now - p.timestamp <= max_age_sec, "price is stale");

    p.price
}
```

---

## Step 3 — Store the oracle address in contract storage

Do not hardcode the oracle contract ID. Store it in instance storage so an admin can update it when the oracle is redeployed:

```rust
const ORACLE_KEY: soroban_sdk::Symbol = symbol_short!("oracle");

#[contractimpl]
impl MyContract {
    pub fn init(env: Env, admin: Address, oracle_id: Address) {
        admin.require_auth();
        env.storage().instance().set(&symbol_short!("admin"), &admin);
        env.storage().instance().set(&ORACLE_KEY, &oracle_id);
    }

    pub fn set_oracle(env: Env, oracle_id: Address) {
        let admin: Address = env.storage().instance().get(&symbol_short!("admin")).unwrap();
        admin.require_auth();
        env.storage().instance().set(&ORACLE_KEY, &oracle_id);
    }

    pub fn get_price(env: Env, symbol: Symbol) -> Option<i128> {
        let oracle_id: Address = env.storage().instance().get(&ORACLE_KEY).unwrap();
        let client = oracle_interface::OracleClient::new(&env, &oracle_id);
        client.lastprice(&Asset::Other(symbol)).map(|p| p.price)
    }
}
```

---

## Step 4 — Read multiple prices in one call

Use `lastprices` to fetch several assets in a single Soroban invocation:

```rust
use soroban_sdk::vec;

pub fn collateral_values(env: Env, oracle_id: Address) -> soroban_sdk::Vec<Option<i128>> {
    let client = oracle_interface::OracleClient::new(&env, &oracle_id);
    let assets = vec![
        &env,
        Asset::Other(Symbol::new(&env, "USDY")),
        Asset::Other(Symbol::new(&env, "PAXG")),
        Asset::Other(Symbol::new(&env, "OUSG")),
    ];
    client.lastprices(&assets)
        .iter()
        .map(|opt| opt.map(|p| p.price))
        .collect()
}
```

---

## Step 5 — Read a historical price

```rust
pub fn price_at(env: Env, oracle_id: Address, bucket_ts: u64) -> Option<i128> {
    let client = oracle_interface::OracleClient::new(&env, &oracle_id);
    let asset = Asset::Other(Symbol::new(&env, "USDY"));
    client.price(&asset, bucket_ts).map(|p| p.price)
}
```

`bucket_ts` must be an exact round-bucket start time (a multiple of `resolution()` seconds).

---

## Step 6 — Convert a scaled integer to a human-readable value (off-chain)

In TypeScript (useful for frontends or indexers reading the oracle via RPC):

```ts
// price from the oracle contract, e.g. 10532847n
// decimals from the oracle contract, e.g. 14
function formatPrice(rawPrice: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const whole = rawPrice / scale;
  const frac = (rawPrice % scale).toString().padStart(decimals, "0");
  return `${whole}.${frac}`;
}

// formatPrice(100532847000000n, 14) => "1.00532847000000"
```

---

## Supported asset symbols

Pass any of these as `Asset::Other(Symbol::new(&env, "<SYMBOL>"))`:

| Symbol | Asset |
| --- | --- |
| `USDY` | Ondo US Dollar Yield |
| `USYC` | Circle USYC |
| `OUSG` | Ondo Short-Term U.S. Government Treasuries |
| `PAXG` | PAX Gold |
| `XAUT` | Tether Gold |
| `TBILL` | OpenEden TBILL |
| `CETES` | Etherfuse CETES |
| `RNVDA` | Reality NVIDIA tokenized stock |
| `AAPLON` | Apple tokenized stock (Ondo) |
| `AMZNON` | Amazon tokenized stock (Ondo) |
| `MSFTON` | Microsoft tokenized stock (Ondo) |
| `GOOGLON` | Alphabet Class A tokenized stock (Ondo) |
| `METAON` | Meta Platforms tokenized stock (Ondo) |
| `TSLAON` | Tesla tokenized stock (Ondo) |
| `NVDAON` | NVIDIA tokenized stock (Ondo) |
| `SGOVON` | iShares 0-3 Month Treasury Bond ETF (Ondo) |
| `SHYON` | iShares 1-3 Year Treasury Bond ETF (Ondo) |
| `IEFON` | iShares 7-10 Year Treasury Bond ETF (Ondo) |
| `USFRON` | WisdomTree Floating Rate Treasury Fund (Ondo) |
| `XAUM` | Matrixdock Gold |
| `SPYX` | S&P 500 tokenized stock (xStock) |
| `QQQX` | Nasdaq tokenized ETF (xStock) |
| `AAPLX` | Apple tokenized stock (xStock) |
| `TSLAX` | Tesla tokenized stock (xStock) |

---

## Verify on testnet with the Stellar CLI

Before writing any contract code, confirm the oracle is live and returning data:

```sh
# Latest USDY price
stellar contract invoke \
  --id CBXYFB5XSDRDRMZ5MBICL226IYUZEFSJI6QVS527ZT2JXYQJU6GYJ4RW \
  --network testnet \
  --source <any-testnet-identity> \
  -- lastprice \
  --asset '{"Other": "USDY"}'

# Decimal scale
stellar contract invoke \
  --id CBXYFB5XSDRDRMZ5MBICL226IYUZEFSJI6QVS527ZT2JXYQJU6GYJ4RW \
  --network testnet \
  --source <any-testnet-identity> \
  -- decimals

# All registered assets
stellar contract invoke \
  --id CBXYFB5XSDRDRMZ5MBICL226IYUZEFSJI6QVS527ZT2JXYQJU6GYJ4RW \
  --network testnet \
  --source <any-testnet-identity> \
  -- assets

# Latest PAXG price (gold)
stellar contract invoke \
  --id CBXYFB5XSDRDRMZ5MBICL226IYUZEFSJI6QVS527ZT2JXYQJU6GYJ4RW \
  --network testnet \
  --source <any-testnet-identity> \
  -- lastprice \
  --asset '{"Other": "PAXG"}'
```

You can also query the HTTP API if the backend is running:

```sh
# All latest prices
curl https://<your-service-url>/prices

# USDY price history
curl "https://<your-service-url>/history?asset=USDY&limit=20"

# Backend health, including current contract ID and WASM hash
curl https://<your-service-url>/health
```

---

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Hardcoding the contract ID | Store it in contract instance storage and expose a guarded setter |
| Using `price` as a float | It is an `i128` integer — always divide by `10^decimals` in display code only |
| Not checking `timestamp` | Add a staleness check against `env.ledger().timestamp()` before trusting the price |
| Calling `lastprice` for a symbol not in the registry | Returns `None`; check `/assets` or the contract's `assets()` method |
| Assuming the price is in full dollars | It is scaled by `10^decimals` — call `decimals()` once and cache the result |
