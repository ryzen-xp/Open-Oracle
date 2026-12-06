# Evidence directory

Each subdirectory maps to a deliverable or failure-handling scenario in `docs/bounty.md`.

| Directory | Bounty row |
| --- | --- |
| `upgrade-v3/` | "Demonstration of contract upgrade while service is running" |
| `failure-scenarios/01-crash/` | "Kill process mid-submit; restart reconciles by hash" |
| `failure-scenarios/02-corrupt-artifact/` | "Corrupt artifacts file; last-known-good retained" |
| `failure-scenarios/03-provider-down/` | "One provider blocked; round continues if minSources met" |

## How to populate

Run the corresponding script under `scripts/` and paste the output files here before submitting.

None of these files are fabricated — placeholders exist so the structure is clear before the live demo.
