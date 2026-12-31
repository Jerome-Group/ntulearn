# Scheduled imports

The agent tests `npm run watchdog` in isolation. Inspect `npm run health` and
`npm run status` locally. Replay with `bin/ntulearn-agent drive watchdog`.
Compare exit, scheduled attempt and each receipt. The fixture holds a writer
lock, interrupts a writer after its running receipt, advances the Singapore clock and recovers.
Look for a missed start even when yesterday's import finished late.

[Scope and control](../../watchdog-ownership/SKILL.md)

Read the attempt log under `logs/<attemptId>.json` next to `latest.json`.
Match its `run` to the schedule. Inspect each attempted site's `access` and
`transfers`. A locked membership and a refused course both lack a current
manifest. A confirmed empty course completes with zero entries and
`access: empty`, even if the listing contains empty folders. An unread feed
or the disappearance of previously recorded sources stays partial and
reports `access: open`, including on retry. The receipt covers
the materials check. Replay a reopened course and confirm one transfer
per edition.
