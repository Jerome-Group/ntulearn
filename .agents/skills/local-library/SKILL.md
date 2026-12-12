---
name: local-library
description: Check bounded search, HTML reading, queue order and recovery from invalid input.
---

# Offline library

Run `bin/ntulearn-agent formal offline-library` from the checkout root.
[Source bindings](source.sha256) · [Required controls](controls.json)

Install Google Chrome. [The suite](../verify/scripts/flow-proof.mjs) compares
`searchMaterials` with non-overlapping matches across two pages, seven strings
per page, four queries and three course selections. Caps of two passages per
page and three overall force omissions. `accept-unmatched-page` must break
the CLI search witness.

Compare [scan outcomes](library.mmd) with actual exits, including recovery
after an oversized file. Check [reader transitions](reader.mmd) against the
export in a fresh offline browser. Two pages exercise filter retention, query
recovery, queue order, swaps and reload. These cases cover neither arbitrary
Unicode nor every browser or queue size.

Sync commit `b36378b1ad514edc91e7ea1c9687a1eafdba69eb`.
