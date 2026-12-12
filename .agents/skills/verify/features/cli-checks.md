# CLI and checks

## Sub-features

Command discovery, check selection and private failure evidence.

## How to get to it (user POV)

`npm run --silent capabilities -- authentication` selects a feature.
Run `npm run check -- --evidence .scratch/check-evidence-new` with a fresh suffix.

## Driving it with drive.mjs

`bin/ntulearn-agent drive cli-and-checks` needs no configuration.
Check for matching scripts, exit 2 on unknown selections and `unrun` on
unselected checks. Read back both receipt hashes and their private modes.
`formal cli-and-checks` must reject a local command routed to sync.

## Gotchas

`run.result.json` precedes final evidence settlement. Check the command's
final JSON and exit. Native failures retain stream prefixes. `npm run format`
rewrites files. Use `npm run format:check` to inspect.
