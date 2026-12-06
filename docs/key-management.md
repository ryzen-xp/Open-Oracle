# Key management

## Current state (after initial deploy)

The `caatinga.artifacts.json` shows the same address for both `admin` and `publisher`. This is the initial deploy state. **Phase 5 must be executed before claiming real key separation.**

## Step 1: Generate a dedicated publisher key

```sh
stellar keys generate publisher-open-oracle --network testnet
stellar keys fund publisher-open-oracle --network testnet
```

Note the public key:

```sh
stellar keys address publisher-open-oracle
```

## Step 2: Set the publisher on-chain (admin must sign)

```sh
stellar contract invoke \
  --id <CONTRACT_ID_FROM_CAATINGA_ARTIFACTS> \
  --network testnet \
  --source <admin-identity-alias> \
  -- set_publisher \
  --new_publisher <PUBLISHER_PUBLIC_KEY>
```

After this call, update `.env`:

```sh
PUBLISHER_SECRET_KEY=<new publisher secret>
```

Restart the service. The admin key is now only needed for contract upgrades and asset registration.

## Step 3: Admin multisig (optional hardening)

Create a 2-of-3 multisig admin account on Stellar:

```sh
# Create the multisig account (run once)
stellar account create multisig-admin --network testnet
stellar keys fund multisig-admin --network testnet

# Set thresholds and add co-signers via setOptions
# (use Stellar Laboratory or a script — untested with ctg deploy --source)
```

Then rotate admin:

```sh
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  --source <current-admin-alias> \
  -- transfer_admin \
  --new_admin <MULTISIG_ACCOUNT_ADDRESS>

# The multisig account must then call accept_admin with enough signatures.
```

**Note:** Whether `ctg deploy --source` works with a multisig signing account is **untested**. If it does not, upgrades must be done via `stellar contract invoke upgrade` signed manually. See `docs/caatinga-friction-log.md`.

## Rules enforced in this project

| Rule | Implementation |
| --- | --- |
| `.env` never committed | `.gitignore` entry |
| `.env.example` has no values | Verified in `.env.example` |
| Signing keys from env vars only | `config.ts` reads `PUBLISHER_SECRET_KEY`, `ADMIN_SECRET_KEY` |
| `--source` is always an alias | `package.json` `deploy` script; documented in README |
| Keys never logged | `signer.ts` and `publisher.ts` do not log key material |
| Admin ≠ publisher | Enforced after Step 2 above |
| Secret scanner | `.gitleaks.toml` + pre-commit hook (see `.pre-commit-config.yaml`) |
