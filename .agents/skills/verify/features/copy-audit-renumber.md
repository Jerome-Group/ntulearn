# Copy, audit and renumber

## Sub-features

Additive copies and revisions, presence checks, file moves and claim recovery.

## How to get to it (user POV)

With authenticated Chrome and separate mounted destinations, the Owner runs
`npm run sync -- AB1234` then `npm run verify -- AB1234`. Renumbering needs a
separate decision and backup. See [recovery](../../../../docs/import-safety.md#recover-a-rename).

## Driving it with drive.mjs

`bin/ntulearn-agent drive custody` checks all three missing-config refusals.
`formal custody` first finds missing files, copies with unread announcements,
then reuses both pages. After a position change, check the renamed bytes.
An annotated page must survive a conflict. Compare status, exit and files.
`node --test test/source-editions.test.mjs` covers revised sources.

## Gotchas

`complete` counts paths in the visible walk. Check `refused`, `unread` and
source editions separately. An edited page can count as present. A recovery
claim stops renumbering that course. Never discard it to force a retry.
