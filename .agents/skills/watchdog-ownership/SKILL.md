---
name: watchdog-ownership
description: Check lock ownership, child settlement, bounded retries and sign-in advice.
---

# Watchdog ownership

Run `bin/ntulearn-agent formal watchdog` from the checkout root.
[Source bindings](source.sha256) · [Required controls](controls.json)

[modelWatchdog](../verify/scripts/flow-proof.mjs) predicts command order,
waits and terminal verdicts for at most three attempts. Compare
[the chart](watchdog.mmd) with `runWatchdog` and `runWatchdogLocked`,
their logs and the published digest. A timeout or error must settle before
the next child starts. `retry-identity-provider-stall` must fail the
first-attempt stop assertion.

One CLI path uses the native lock and synthetic campus. The other cases
simulate child events, lock contention, missing acknowledgement, failures,
recovery and exhaustion. The [child tests](../../../test/watchdog-child.test.mjs)
exercise real pipes. Scheduling, descendant cleanup after a host failure
and real login recovery need separate evidence.

Sync commit `b36378b1ad514edc91e7ea1c9687a1eafdba69eb`.
