# NTULearn Sync

Copy pages, announcements and attachments into a private folder per NTULearn
site. The importer reads upstream. It never submits coursework, interprets
deadlines or updates the account.

## First copy

Use Node.js 24.12+ and Google Chrome. Only the Owner signs in and runs live
commands. Keep the checkout, profile, config, logs and copies private.

1. Run `npm ci --ignore-scripts`. Copy [the example](config/courses.example.json)
   to `config/courses.json`. Start with an empty `courses` list. Paths resolve
   from the checkout even when `NTULEARN_CONFIG_PATH` selects another file.
2. Run `npm run login`. Finish sign-in in Chrome. Press Enter when Courses
   appears. Use `npm run discover` to get the private site IDs.
3. Set `driveMountPath` and give each site its own `courseId`, `key` and
   `destination`. A tutorial needs a separate folder. A research mirror must
   match the project's declared site and destination. Use `enabled: false`
   for a deliberate exclusion. An unconfigured site has unknown coverage.
4. Check storage with `npm run health`. Run `npm run sync -- AB1234` and
   `npm run verify -- AB1234`. Substitute your key or use `all` for every
   enabled site. Keep authored notes outside importer folders.

## Read the result

| Command | What it establishes |
| --- | --- |
| `npm run health` | Local profile permissions and destination readiness. It never opens Chrome. |
| `npm run status` | Whether the latest scheduled run covers the configured sites for this morning, with matching receipts and manifests. |
| `npm run verify -- all` | Checks the Course.md binding and the lengths and SHA-256 of manifest files. Has no browser or network dependency. A legacy archive can match its records and still have unknown coverage. |
| `npm run watchdog` | The Owner's scheduled acquisition and byte check. A manual sync cannot satisfy this run. |

A nonzero exit needs attention. Read the per-site result first. Preserve local
edits and resolve conflicts before retrying. A refused site, unread feed,
uncopied item, empty walk or failed verification prevents a complete result.
The private run log lists uncopied item paths. An older success stays visible as history. A running receipt can mean the
writer stopped. Check the writer and logs before retrying.

Keep `Source editions/` with the original files. New revisions can appear
beside them. Saved paths stay pinned when course ordering changes. Reuse of
an attachment requires a matching dated fingerprint and a fresh local hash
check. Without reliable metadata the importer fetches the bytes again.
Upstream changes invisible in all supplied revision metadata can go undetected.

Some files redirect to a separate Blackboard host. The importer opens that
file without the campus session. If the redirect is refused, check the file
in NTULearn and keep the earlier copy.

External tools and streams remain online. The importer excludes hidden items,
submissions, answers, grades and discussion content. It checks access to the
conversation listing. Consult NTULearn for current details.

## Schedule the watchdog on macOS

Use the [LaunchAgent example](config/com.jerome-group.ntulearn.watchdog.example.plist)
for 05:00 Singapore time on a Mac set to that zone. Set absolute paths, create
the private log parent, preserve any host storage guard and check the actual
mount. The example uses the same one-line launch shim as existing installations.

For a new job, put the plist in `~/Library/LaunchAgents` without `.example`
in its filename. Bootstrap it once in the logged-in account.

```sh
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/com.jerome-group.ntulearn.watchdog.plist
launchctl print "gui/$(id -u)/com.jerome-group.ntulearn.watchdog"
```

The expected run changes at 05:00. A missing start becomes missed at 05:30.
A run still marked running after 30 minutes is interrupted. Later successful
starts show catch-up. The default deadline is 20 minutes, with five seconds to settle before a hard stop. A failed Chrome
launch retries once after one second. Sign-in or cleanup failures need review.

Look beside `statePath` for `latest.json` and `logs/<attemptId>.json`.
The old state file and sync stamps are historical. A busy manual writer
causes a skipped watchdog. A second watchdog exits 75 without changing the
active run. Check launchd stderr if no new summary appears.

## Verification profile

On 12 December 2026, @jerome-queck authorized lightweight verification for
this rebuild. CI checks types, formatting, the [offline journeys](.agents/skills/verify/features/README.md),
the protected template and PR commits for credentials. Local delivery also
checks exclusive publication with TLC. Live account access stays with the Owner.

Start with [AGENTS.md](AGENTS.md), [import safety](docs/import-safety.md)
and the [verification guide](.agents/skills/verify/SKILL.md).
See [Contributing](CONTRIBUTING.md) and the [MIT license](LICENSE).
