---
name: local-observations
description: Verify bounded local status admission, independent of upstream state.
---

# Local observations

Use for changes to [local observations](../verify/features/local-health-status.md). The suite exhausts four digest verdicts across four age offsets, including the 48-hour boundary and a future timestamp. A source mutation admitting future receipts must fail the native status witness. Upstream completeness and artifact byte verification remain unrun.

Run `node .agents/skills/verify/scripts/flow-proof.mjs local-health-status` and `shasum -a 256 -c .agents/skills/local-observations/source.sha256` from the checkout. Use isolated temporary storage. Review observed traces against the source when updating the bound inputs.
