---
name: schema-admission
description: Check command ownership, schema admission and required flow coverage.
---

# Schema and command ownership

Run `bin/ntulearn-agent formal cli-and-checks` from the checkout root.
[Source bindings](source.sha256) · [Required controls](controls.json)

The [admission suite](../verify/scripts/schema-proof.py) copies tracked files,
then calls the driver, `capabilities` and `check contracts`. Owner-only,
browser and network classifications must agree for the six live commands.
The local tools must reach their declared scripts.

Review the rejected variants across all five owners. `offline-runs-live`
routes status to sync. `missing-owned-binding` removes the session source
while custody still lists it. Both must fail for those reasons. This checks
the registered paths and arguments. The other suites exercise their effects.

Sync commit `60e296be9cf3901e0438ae844a2a8809745f491b`.
