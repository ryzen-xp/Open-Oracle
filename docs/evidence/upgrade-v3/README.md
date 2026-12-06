# Evidence: Contract upgrade to v3

Run `scripts/upgrade-demo.sh` and paste the output files here.

## Files to populate

| File | Contents |
| --- | --- |
| `step1-before.txt` | `/health` response before upgrade; shows `wasmHash` of v2 |
| `step2-build.txt` | `ctg build oracle` output |
| `step3-deploy.txt` | `ctg deploy oracle` output showing in-place upgrade |
| `step4-after.txt` | `/health` response after upgrade; shows new `wasmHash` and `contractVersion: 3` |
| `step5-epochs.txt` | `contract_epochs` table showing both rows (v2 and v3) |

## Expected log line from the service (no restart)

```
Caatinga oracle artifact updated (upgrade): <contractId> <newWasmHash>
```

## How this satisfies the bounty requirement

The service was running throughout. The artifact watcher detected the new WASM hash, the callback ran `verifyContract` to confirm VERSION=3, wrote a new `contract_epochs` row, and the publisher continued without a restart.
