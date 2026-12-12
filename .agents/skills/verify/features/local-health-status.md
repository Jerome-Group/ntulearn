# Local health and status

## Sub-features

Path readiness, sync receipt freshness and the last published watchdog result.

## How to get to it (user POV)

Run `npm run health` and `npm run status`. Inspect each check and its action.

## Driving it with drive.mjs

`bin/ntulearn-agent drive local-health-status` uses temporary directories,
aliases and FIFOs. A ready fixture exits 0. A profile alias fails even if its
target is private. A destination alias inside Drive passes, an escaping one
blocks. Check that rejected inputs leave the fixture unchanged.
`formal local-health-status` varies permissions and the receipt and digest ages.

## Gotchas

A missing or running receipt blocks. A stale red digest still fails even
when labelled stale. Local observations leave session validity and upstream
completeness unrun.
