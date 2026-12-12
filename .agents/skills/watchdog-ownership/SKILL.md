---
name: watchdog-ownership
description: Check writer exclusion, status, interrupted runs and the morning deadline.
---

# Watchdog ownership

Run `bin/ntulearn-agent formal watchdog`.
[Sources](sources.txt) · [Suite](../../../test/watchdog.test.ts) · [Chart](watchdog.mmd)

The model enumerates six outcomes per row across zero through four sites.
The refused-only control must produce failure. Compare the contention chart
with two CLI writers and the subsequent manual copy. Separate probes check
Singapore clock boundaries, death during a site read and retry. Locks assume
cooperating processes on one host. The suite cannot establish launchd wake
behavior or cross-device exclusion.
