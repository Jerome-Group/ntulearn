# Watchdog

## Sub-features

Destination checks, lock ownership, copy and audit, retries and publication.

## How to get to it (user POV)

The Owner runs `npm run watchdog` with a mounted Drive and signed-in Chrome,
or inspects the [scheduled job](../../../../README.md#schedule-the-watchdog-on-macos).
Compare its exit, timestamp, `latest.json` and the referenced run log.

## Driving it with drive.mjs

`bin/ntulearn-agent drive watchdog` expects the missing-config action, then
a red digest with zero attempts for an absent Drive. `formal watchdog` runs
one successful locked CLI copy against the fixture and simulates failures,
retry waits and delayed closes. Use `node --test test/watchdog-child.test.mjs`
for the child protocol.

## Gotchas

Yellow means lock contention. A previous green digest can outlive a failed
child. Only the current child's matching exit and UTF-8 reply count. Drain
through close even beyond 64 KiB. Treat an invalid or missing reply as a
failure and inspect this invocation's stderr. Never invoke `watchdog-locked`
directly or publish private logs.
