---
name: local-observations
description: Check private profile modes and the precedence of local receipt and watchdog observations.
---

# Local observations

Run `bin/ntulearn-agent formal local-health-status` from the checkout root.
[Source bindings](source.sha256) · [Required controls](controls.json)

In [proveStatus](../verify/scripts/flow-proof.mjs), `localHealth` must accept
only `0700` across all 512 directory modes and leave session validity unrun.
`localStatus` combines five receipt states, four verdicts and four ages each
(320 cases). Failure outranks a blocked observation, which outranks success.
A future receipt must fail. `future-receipt` removes validation and must
break that assertion.

The model supplies metadata and a fixed clock. Replay aliases, pipes and
oversized files through [the CLI](../verify/features/local-health-status.md).
No check here establishes remote freshness.

Sync commit `60e296be9cf3901e0438ae844a2a8809745f491b`.
