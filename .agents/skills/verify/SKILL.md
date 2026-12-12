---
name: verify
description: Drive NTULearn offline, replay subsystem controls and check evidence before delivery. Use npm run verify only for an Owner-run live presence audit.
---

# Verify NTULearn

## Launch

From the checkout root use Node `^22.13.0 || >=24`, Python 3.9+, Git and
`npm ci --ignore-scripts`. Use private temporary storage. The driver supplies
synthetic configuration and destinations. Never substitute student data.

## Doctor

`bin/ntulearn-agent doctor` checks the profile, runs `capabilities` and
`check contracts`, and prints the evidence path. Each drive includes doctor.
If a run fails, inspect the first failing record and any follow-up doctor
result. Correct the cause before retrying with fresh evidence.

## Drive

Choose a name from [the map](features/README.md). From the root, for example,

```sh
bin/ntulearn-agent features
bin/ntulearn-agent feature offline-library
bin/ntulearn-agent drive offline-library
bin/ntulearn-agent formal offline-library
```

Omit the name to run all journeys. `schema` prints their exact commands,
bindings, controls and charts. `drive` tests the CLI, including refusals.
`formal` checks hashes and runs the bounded models and counterexamples.
The reader uses installed Chrome offline. Session, custody and watchdog use
a synthetic campus. Only the Owner can confirm live access, writes or retries.

## Evidence

Inspect `.scratch/verify-*/run.json` and each command record for exit, output,
assertions, before/after hashes and cleanup. `verified-unreachable` identifies
the remaining live prerequisites. Formal logs list traces and `CONTROL` names.
For each changed source review the diff and its model, replay the affected
cases and refresh the owning `source.sha256` entries after checking correspondence.

For delivery, install TLC with `node .agents/skills/additive-publication/scripts/setup.mjs`.
From a clean committed checkout use the full protected base and a new absolute
output directory outside the checkout.

```sh
bin/ntulearn-agent verify --base "$BASE" --output "$OUT"
bin/ntulearn-agent land --pr "$PR" --proof "$OUT/report.json"
```

Check `report.json` and logs against the reviewed head and base. Add `--apply`
to `land` only for the protected squash. Follow [the engineering guide](../../../docs/engineering.md)
for a template upgrade.

## Cleanup

Wait for children to close. An unconfirmed stop can leave a fixture for
inspection. Keep the evidence private. Remove only settled fixtures and
scratch directories from your own run.

## Helpers

[scripts/drive.mjs](scripts/drive.mjs) needs POSIX `mkfifo` for local evidence.
Full proof also needs `shasum`, `lockf` on macOS or `flock` on Linux, Java 11+
and the [credential scan](../../../scripts/check-secrets.sh). Set
`TLA2TOOLS_JAR` to reuse a verified local jar.
