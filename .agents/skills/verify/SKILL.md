---
name: verify
description: Drive ntulearn's real CLI with isolated offline fixtures and retained evidence. Use to verify changes or follow its feature map; upstream commands still require the Owner.
---

# Verify ntulearn

Read [the feature index](features/README.md), then the affected feature. This skill drives the CLI; `npm run verify` is the separate, live course-presence audit.

## Launch

From the checkout root, use Node `^22.13.0 || >=24` and run exactly `npm ci --ignore-scripts`. No build, server, browser download, or media setup is needed. Ready means installation exits `0` and doctor passes.

Each CLI invocation gets a fresh OS temporary directory and an explicit `NTULEARN_CONFIG_PATH`. Never substitute the real configuration, profile, or Drive. The helper runs short processes serially; there is no shared app instance.

## Doctor

Run `node .agents/skills/verify/scripts/drive.mjs doctor`. It drives real `capabilities` and `check contracts`, requires schema version `1`, script/index parity, and passing repository contracts. Every journey runs doctor first and repeats it after an unexpected result before stopping. Expected refusals are assertions, not surprises.

After a doctor or harness failure, inspect its evidence. Correct skill drift within this directory and retry once with fresh evidence. Report product failures; do not weaken assertions. A stopped or timed-out child must settle before another drive.

## Drive

Use `bin/ntulearn-agent features`, `bin/ntulearn-agent feature NAME`, and
`bin/ntulearn-agent drive NAME` to discover and drive the registered journeys.
For example, `bin/ntulearn-agent drive offline-library` runs the ordinary
library CLI against synthetic course files.

Run `bin/ntulearn-agent schema` for bounded formal coverage, source bindings,
and important flow charts. To prove a clean candidate, run
`bin/ntulearn-agent verify --base FULL_SHA --output ABS` after installing the
TLC tool in the additive publication skill. For adoption, supply
`--template-tree TREE` using the independently reviewed local Git tree. Use
a fresh external output directory and external temporary paths. Review the
exact report and logs with
`bin/ntulearn-agent land --pr NUMBER --proof ABS/report.json`. Supply the same
reviewed `--template-tree TREE` for first adoption. Add `--apply` for the
explicit squash after review. The command verifies the retained report,
runs the protected-byte guard, and checks the required hosted contexts on
the current PR. It does not rerun the suite.

Use `node .agents/skills/verify/scripts/drive.mjs` followed by one journey:

| Journey | Proof |
| --- | --- |
| `cli` | Script/index parity, capability selections, private evidence readback, unselected checks, usage |
| `local` | Profile/destination alias safety, nonobject config refusal, bounded no-follow receipt/digest reads, local status |
| `library` | Literal passages and Unicode locations, bounded omissions, safe HTML/CSP, receipt independence, local exclusions/refusals |
| `session` | Missing-config refusals for login and discovery |
| `copy` | Missing-config refusals for sync, presence audit, and renumber |
| `watchdog` | Missing-config refusal for the scheduled run |

The last three prove the configuration boundary only. Report full journeys as `verified-unreachable`, with the attempted route and the feature's Owner/auth/Drive prerequisites. The Owner invokes actual live commands. Do not open Chrome, inspect session contents, or spend the saved session to improve coverage.

Run the repository's existing checks once when relevant: `npm run check -- --evidence .scratch/check-evidence-unique`. Replace `unique` with a fresh suffix. This preserves original failing invocation details; use them rather than adding another check framework. `check:syntax`, `check:contracts`, `test`, `lint`, and `format:check` are indexed alternatives. `format` writes repository files; reserve it for deliberate formatting work.

CI runs the existing checks, then all six helper journeys. Failures print bounded check captures and synthetic journey evidence in the job log. Its green gate proves offline behavior and configuration refusals; full Owner journeys retain their prerequisites.

## Evidence

Each helper invocation prints its unique `.scratch/verify-*` directory. One JSON record per command retains the configuration override, stdout, stderr, exit code, signal/settlement, assertions, and before/after fixture modes, types, link targets and regular-file SHA-256 hashes. `run.json` states outcome and unreachable prerequisites. The CLI journey also retains a separate fresh `.scratch/check-evidence-*` directory and records its verified receipts. Synthetic filesystem inputs cross production boundaries; no internal setters or mocked NTULearn responses count as live proof.

Expected observations must match both exit code and structured result. A local pass leaves session validity and upstream completeness unrun. For Owner-run mutations, retain private before/after destination evidence and the real report; a refusal does not prove download, rename, or retry behavior.

## Cleanup

The helper removes only its temporary fixture directories, in `finally`, and confirms each saved evidence record exists after cleanup. Evidence stays in `.scratch/verify-*`, including failed attempts. Never clear shared state or kill processes by name.

The fixed command set uses short in-process offline routes and early configuration refusals. Each child has a 15-second limit and 2 MiB per output stream. Timeout or interruption kills that exact child, then waits for its close. Unconfirmed settlement preserves the fixture and stops further driving. Never add browser sessions or subprocess-spawning checks to this runner; use the existing check command for those.

## Helpers

`scripts/drive.mjs` is executable; the invocations need Node and installed repository dependencies. The local journey additionally uses POSIX `mkfifo` to create empty synthetic pipes. Keep the six feature files indexed as commands change. For a full source-and-drive upkeep pass, use the installed `maintain-verification-skill` skill against this directory; retain its per-feature coverage and unreachable reasons.
