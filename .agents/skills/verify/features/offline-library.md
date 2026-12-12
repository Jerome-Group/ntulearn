# Offline library

## Sub-features

Local search, HTML export, two readers and a temporary queue.

## How to get to it (user POV)

Run `npm run --silent library -- --query convergence`. For the
[reading desk](../../../../README.md#search-saved-courses), redirect `--html`
to a new private file outside course folders.

## Driving it with drive.mjs

`bin/ntulearn-agent drive offline-library` checks Unicode locations, omissions,
unsafe paths and the exported content policy. A clean empty scan exits 0.
An oversized page yields partial results and exit 1.
`formal offline-library` opens only its synthetic export in fresh offline Chrome.
Compare two pages, change the course filter, fix an overlong query, reorder
the queue, open the next page and reload.

## Gotchas

A filter preserves the reader position. A new query resets it. Reload clears
the queue. Exports can include text outside the current results. Attachment
matches refer to filenames.
