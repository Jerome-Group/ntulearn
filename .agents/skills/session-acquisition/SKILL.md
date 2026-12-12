---
name: session-acquisition
description: Check startup cleanup and course pagination with synthetic browser responses.
---

# Session acquisition

Run `bin/ntulearn-agent formal session-discovery` from the checkout root.
[Source bindings](source.sha256) · [Required controls](controls.json)

[The suite](../verify/scripts/flow-proof.mjs) checks `openSignedInContext`
on ready, encoded-path, failed startup and failed cleanup paths.
`readCollection` runs all 16 two-page graphs with stop, local and external
continuations. Reject cycles and off-site continuations before another read.

Compare [the chart](session.mmd) with login and discovery in the real CLI.
[The fixture](../verify/scripts/campus.mjs) replaces Chrome at launch.
`skip-startup-cleanup` must expose an unsettled browser and
`discard-membership-pages` must lose the second membership. These probes
cannot confirm SSO, MFA or a saved session.

Sync commit `b36378b1ad514edc91e7ea1c9687a1eafdba69eb`.
