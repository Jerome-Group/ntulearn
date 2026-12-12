# Offline verification map

`bin/ntulearn-agent feature NAME` shows the route and pass criteria.
Use `drive NAME` for CLI evidence and `formal NAME` for the corresponding model and controls.

| Driver name | Public npm commands | Source entry points |
| --- | --- | --- |
| [`cli-and-checks`](cli-checks.md) | `capabilities`, `check`, `check:syntax`, `check:contracts`, `test`, `lint`, `format`, `format:check` | `src/cli.mjs`, `src/capabilities/index.mjs`, `src/capabilities/check.mjs`, `package.json` |
| [`local-health-status`](local-health-status.md) | `health`, `status` | `src/capabilities/health.mjs`, `src/capabilities/status.mjs`, `src/sync/import-status.mjs` |
| [`offline-library`](offline-library.md) | `library` | `src/library/catalogue.mjs`, `src/library/search.mjs`, `src/library/workspace.mjs`, `src/cli.mjs`, `src/config.mjs` |
| [`session-discovery`](session-discovery.md) | `login`, `discover` | `src/ntulearn/session.mjs`, `src/ntulearn/client.mjs`, `src/config.mjs` |
| [`custody`](copy-audit-renumber.md) | `sync`, `verify`, `renumber` | `src/sync/course.mjs`, `src/sync/verify.mjs`, `src/sync/renumber.mjs`, `src/sync/renumber-files.mjs` |
| [`watchdog`](watchdog.md) | `watchdog` | `src/watchdog/run.mjs`, `src/watchdog/verdict.mjs` |
