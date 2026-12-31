---
name: verify
description: Run NTULearn offline journeys, check delivery evidence and reproduce the consumer handoff.
---

# Verify NTULearn

Use Node 24.12+, Git, a POSIX shell, `mkfifo`, and macOS `lockf` or Linux
`flock`. Set private temporary and cache locations. Run `npm ci --ignore-scripts`
then `bin/ntulearn-agent doctor` and `npm run check`. The [journeys](features/README.md) isolate their own
sites, profile and clock. Use the [manual library](features/manual-library.md) for paired examples.
The lesson replay covers the daily and weekly jobs with FFmpeg, ffprobe and a synthetic reader. No account required.
Use [lecture notes](features/lecture-notes.md) for late registrations, local matching and reader retry and reuse.
Use the [scheduled replay](features/custody.md) for a simulated morning. Never substitute account data.

Use `bin/ntulearn-agent features`, `feature NAME`, `drive NAME` or
`formal NAME` for a single area. The native controls run in the journeys.
The custody model also needs Java 11+ and TLA+ tools 1.7.4. Set
`TLA2TOOLS_JAR` or install once with `node scripts/tlc.ts --install`.

For delivery use Python 3, the [scanner](../../../scripts/check-secrets.sh),
a clean commit, the full protected base and a new absolute evidence directory
outside the checkout with an existing parent.

```sh
bin/ntulearn-agent verify --base "$BASE" --output "$OUT"
bin/ntulearn-agent land --pr "$PR" --proof "$OUT/report.json"
```

Review the log digests and source tree in the report. Check the native traces,
controls and TLC counterexamples. Add `--apply` only for the explicit protected
squash after review. Compare the merge tree and parent with the report and
exercise the installed command. Follow the [engineering guide](../../../docs/engineering.md)
for a template upgrade.
