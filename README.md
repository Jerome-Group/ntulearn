# NTULearn Sync

Save the pages, announcements and attachments you can see in NTULearn. Read
the Markdown and search your copy offline. NTULearn stays read-only.

## First copy

Use Node.js `^22.13.0 || >=24` and installed Google Chrome. Keep the checkout
and each course folder private. Only the Owner signs in and runs live commands.

1. Run `npm ci --ignore-scripts`.
2. If you have no configuration yet, copy
   [the example](config/courses.example.json) to `config/courses.json`.
   Set `courses` to `[]` until you have your site IDs. Paths resolve against
   the checkout, including when `NTULEARN_CONFIG_PATH` selects another file.
3. Run `npm run login`. Complete NTU sign-in in Chrome. When the Courses page
   appears, press Enter in the terminal to close the window.
4. Run `npm run discover`. Put each site's `id` in `courseId` and give it a
   short `key`. Use a separate destination for each site. A lecture and a
   tutorial can share a module code. Give them sibling folders such as
   `NTULearn` and `NTULearn_Tutorial`. Keep your own notes outside both.
5. Check the paths with `npm run health`. Mount the configured drive before
   writing. Run `npm run sync -- AB1234` with your key, then
   `npm run verify -- AB1234`. Use `all` for every configured site.

The saved profile grants access to your account. Never share it, your local
configuration, state, exports or raw logs. Follow [import safety](docs/import-safety.md)
before moving data or recovering a failed copy.

## Read the result

| Question | Where to look |
| --- | --- |
| Did the copy finish? | Read `Sync status.json` in the destination. `Last synced.md` records an attempt. A running receipt can also mean interruption. |
| Is something missing? | The Owner runs `npm run verify -- all`. Check `refused`, `unread`, `missing` and `notCovered` even if `complete` is true. |
| Is the local evidence current? | `npm run status` flags receipts and watchdog digests older than 48 hours. `npm run health` checks local paths without opening a session. |
| Did the bytes survive? | Compare the files with the source. Verification counts paths in this walk. An edited or truncated file can still count as present. |

Sync leaves earlier files in place if a site disappears or changes order.
Revisions can appear beside the original with a source suffix. Preserve
`Source editions` with the course. If sync reports a conflict, save the local
edit separately and compare it with NTULearn before retrying. Never delete
a file just to make the count green.

Ordinary audio and video attachments are files. External players and tools
remain links. The copy excludes hidden items, submissions, answers, grades,
discussion posts and streamed lectures. Open NTULearn for current assessment
details.

## Search saved courses

```sh
npm run --silent library -- --course AB1234 --query convergence
npm run --silent library -- --html > /private/path/study-desk.html
```

Choose a fresh private output path **outside every course folder**. The shell
opens it before the command starts. The HTML contains the selected courses'
readable text and local paths, even when you start with a query.

Open the HTML locally. Search matches text and relative paths, including
attachment names. Choose **Read page** and **Compare** to open two sources.
Changing the query resets the occurrence positions. A course filter keeps
both readers open. Reloading clears the reading queue. Moving files can break
their links.

An empty result can be a successful scan. Check `diagnostics` and `limits`
for omitted text. The library reports scan problems separately from sync
receipts. It does not inspect attachment contents.

## Restore course order

Only run `npm run renumber -- AB1234` if you want filenames to follow the
current course order. Stop other writers and back up first. Renames can
break links in your notes and scripts. Review `kept` and `blocked` items.
Folder moves need manual review.

If the report lists `recoveries`, stop. Follow the
[claim recovery procedure](docs/import-safety.md#recover-a-rename) before retrying.

## Schedule the watchdog on macOS

The Owner can run `npm run watchdog` or install the
[LaunchAgent example](config/com.jerome-group.ntulearn.watchdog.example.plist).
Set `driveMountPath` and check access to each destination's first directory
under that mount. A visible directory alone cannot prove a drive is mounted.

For a new installation, put the plist in `~/Library/LaunchAgents` without
`.example` in its filename. Set absolute paths for Node, the checkout and
private logs. Create log parents first. Preserve any host storage guard.
Load the job in the logged-in account.

```sh
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/com.jerome-group.ntulearn.watchdog.plist
launchctl print "gui/$(id -u)/com.jerome-group.ntulearn.watchdog"
```

After the scheduled 05:00 run, check the exit code and a **new** `latest.json`
beside `statePath`. Follow `runLog` for the attempts. Yellow means the lock
was busy and no copy ran. If startup fails before publication, an older
green digest can remain. Inspect the current launchd stderr log.

Each attempt shares a 20-minute default across sync and verification.
That allows about three times the slowest recorded successful attempt.
Set `watchdogTimeoutMs` to override it. Transient failures can retry twice
at 15-minute intervals. If the digest calls for login, follow the sign-in
procedure above. Do not infer expiry from a slow redirect.

## Commands

Use `npm run --silent capabilities` for the command index, effects, limits
and exit codes. Append `-- sync` to inspect one command.

For development, start with [AGENTS.md](AGENTS.md) and
[the offline verification guide](.agents/skills/verify/SKILL.md).
Run `npm run check` for the local checks or `bin/ntulearn-agent features`
for a specific journey. See [Contributing](CONTRIBUTING.md) and [MIT license](LICENSE).
