# NTULearn

Keep a private library of course materials, recordings and transcripts on
a mounted volume. The agent runs an authorized pull and checks what filed.
NTULearn is read-only upstream. Every new site starts disconnected.

NTULearn produces the transcript. Academic OS organizes the finished
files, protects local edits and owns morning filing. Daily imports check
materials. Weekly imports prepare new or unfinished lessons. A manual
pull can do both and never enables a scheduled course.

## Manual import

| Installed command | Result |
| --- | --- |
| `ntulearn pull all` | Discover sites, check every saved site including archived ones, collect materials and media, then file mapped sites if Academic OS is configured. |
| `ntulearn pull AB1234` | Run the same import for one saved site. Use its exact key for a separate tutorial. |
| `ntulearn retry-filing` | Check the latest finished manual pull and retry Academic OS filing from disk without opening Chrome or running speech or vision. |
| `ntulearn review-notes` | Compare registered lecture notes with local lessons and video frames. Requires no campus session. |
| `ntulearn status` | See the scheduled roster and the latest manual attempt, current site, transfers, gaps and filing result. |
| `ntulearn health` | Check private profile permissions and mounted folders without opening Chrome. |
| `ntulearn verify all` | Check receipts, file hashes, source history and local video, transcript and lecture check links offline. |

If Academic OS was unavailable, restore the configured launcher and run
`ntulearn retry-filing`. Check `acquisition` and `filing.status` separately.
Source gaps still count after filing succeeds. An interrupted pull, older
report without an acquisition result or changed configuration needs a new pull.
The original `elapsedMs` values cover acquisition after discovery, filing and
indexing. Each inspected site's media times include gallery downloads in
`gallery`, embedded players in `embeds` and lesson preparation in `local`.

Repeat the same pull after an interruption or correction. A stopped batch
retries a site if its materials or media were incomplete. It skips a completed
site only after checking the saved receipts and files.
For a file interrupted during publication, it checks the saved source digest
against the file on disk before reusing it.
A fresh pull revisits the sites and retries filing even when no source changed.
Exit 75 means a writer is busy. Other nonzero results need attention. Check
the site results, `recordings.json` and the filing report beside `statePath`.
If one site has no current receipt, the importer files the others separately.
Refused sites, incomplete walks and online-only videos stay visible as gaps.
Preserve any local edits before repairing an invalid copy.

## Local files

Open the module’s `Media Gallery/Week 1` through `Week 13`. Each Markdown
lesson links to its TXT and the local video. On the Mac, mount the library
and choose **Play recording**. Text, math and diagrams travel with the
module. Drive web preview cannot open a Mac volume.

Open `Recordings.html` at the library root to browse private copies. In a
private Markdown lesson, choose **Play local video**. Standard clips can
have just a **Video** link. The **Text** links omit cue labels even when
only captions are available.

Academic OS owns placement. If only the teaching week is known, its
Monday is labeled as an estimate. Conflicting dates and recordings without
a defensible week stay private. The producer keeps existing non-class
pairs under `libraryOnly` in `recordings.json`, outside the weekly list.

Keep `Source editions/` and its `.ntulearn-editions` checksums with the
originals. If an earlier record goes missing, the pull stops for that site
until the record is restored. A stable site ID and
source ID identify a resource across reordering. A changed digest identifies
a new edition. Dated, stable attachment metadata allows local reuse after
verification. Without reliable evidence the importer fetches again. A change
invisible in the provider's metadata can escape detection.

The importer reads course pages, announcements, instructor topics and
attachments. It leaves grades, submissions and student replies alone.
When the course lists no items and displays its empty outline, the gallery
check reports no link. A manual pull still flags a site with no sources.
An unfinished outline stays unresolved.

It checks gallery pages, course videos, embedded players and recording
shares. It reads verified HTML attachments as text to find supported
players. If an HTML attachment exceeds 16 MiB or cannot be parsed, the
report names it and the scan continues with other media. The importer
uses offered downloads and verified originals. Streaming access alone
leaves the video unresolved.

## One lesson per recording

With `visualReader` configured, manual and weekly imports read the board
in lectures, tutorials, reviews and related teaching videos. It selects
frames across the recording and sends them with nearby captions to the
configured model. The lesson pairs quoted speech with the visible steps
and selected diagrams. The Markdown and linked TXT omit timestamps.
Private cues align the speech with the board. Brief changes between
sampled frames may be missing.

Use a Markdown editor with math enabled. Inline expressions use `$...$`.
Display equations use `$$` on separate lines. An exercise label belongs
in the following paragraph so it stays visible beside the question.

The importer preserves supplied captions and reviewed speech. A caption
check beside a quote suggests a reading from the screen. It may be wrong.
For a timed claim of an error, local speech recognition can check up to
two 16-second clips. A numeric alternative needs five matching words.
An audio level check flags sound inside long caption gaps. Listen before
accepting a correction. With no captions the local reader transcribes the
whole recording.
A matching VTT, SRT or TXT beside a local video also supplies speech.
The same video can reuse its verified text if the original captions disappear.
Set `visualLessons` to `false` on sites with standard clips to exclude them
from processing. Existing private pairs stay linked.

Repeat the same pull to resume. The producer reuses accepted frame batches
in `Recordings/<video SHA-256>/.visual/`. A finished `Lesson.json` binds the
Markdown, TXT and images to the video. Later title or caption changes do
not trigger another reading. Restore damaged bytes from a verified copy.
The daily watchdog cannot start a model or speech recognition.

## Setup

1. Install Node.js 24.12+, Chrome, FFmpeg including ffprobe, and whisper.cpp
   with `whisper-cli`. Run `npm ci --ignore-scripts`. From a checkout use
   `node src/cli.mjs` in place of `ntulearn`.
2. Copy [the example](config/courses.example.json) to `config/courses.json`.
   Set the real mount, existing private library outside Git and Drive, and
   private profile and state paths. On macOS set `volumeUUID` to the external
   volume UUID. Relative paths resolve from the checkout even with
   `NTULEARN_CONFIG_PATH`. Keep the profile at mode `0700`.
3. Place the verified English model at `.speech/ggml-small.en.bin` in the
   library. [The speech reader](src/media/speech.ts) checks its SHA-256.
   The agent opens `ntulearn login` if needed. Only the account holder
   enters credentials or approves MFA. Continue when Courses appears.
4. Run `ntulearn pull all`. Discovery pins new site IDs in separate
   `Unassigned/` folders. Preserve each folder's `.ntulearn-site` marker.
   Check the term, lecture or tutorial group and site ID before setting a
   `module` and its independent binding in Academic OS. Set `academicOS.launcher`
   and `academicOS.config` to absolute paths to enable manual filing.
   Without them the library works independently.

For visual lessons set the top-level `visualReader` object before the pull.
Use an absolute `executable` path to a signed-in Codex CLI and a vision-capable
`model` supported by that account. The reader runs without web, shell or
app tools. Keep study material within the approved account. Without a
visual reader, eligible recordings can still produce plain text.

The model receives images and text. Effort defaults to `low`. Set
`visualReader.reviewEffort` to `medium` for batches containing doubtful
captions. Set all four `visualReader.budget` fields to override these limits.

```json
{ "runCalls": 16, "runTokens": 400000, "weekCalls": 24, "weekTokens": 600000 }
```

Manual pulls share one run allowance from 05:00 Singapore time. Weekly
retries share one from Saturday 20:00. These and lecture checks draw on the same weekly ledger
from Monday 00:00. The importer reserves one call and 60,000 tokens before
each batch. A completed turn replaces the reservation with input plus
output. Cached input and reasoning are subsets. Unknown usage stays
reserved. These are admission checks. A turn can report more than its
reservation because the CLI only reports totals after the call.
Check `mediaUsage` in `ntulearn status` and `media-usage/<Monday>.json`
beside `statePath`. Deferred batches appear in `recordings.json`. A later
pull resumes from the last accepted batch. Lower the limits to pause new
reader calls without stopping file imports.

Before the first reading, a verified `Reviewed.txt` in
`Recordings/<video SHA-256>/` can supply corrected speech.
To resolve an uncertain meeting, record
evidence in the site's `recordings` entry keyed by video SHA-256. Use
`notes`, the actual Singapore `date`, teaching `week` and `purpose`. An
optional `weekStarts` array holds the 13 teaching Mondays in order.
For a camera with multiple projectors, set `screen` on that digest to
`[x, y, width, height]` in thousandths of the original frame from top left.

For a previously downloaded original, verify its course, player, duration
and speech independently. Store the video as `Recordings/<player ID>/Original.mp4`.
Pin `entryId` in the matching digest entry with the evidence in `notes`.
For a confirmed room capture without a class, `nonTeaching: true` keeps
the video in the private index without creating a weekly transcript.

## Daily materials

The daily watchdog checks the exact enabled course IDs. An explicit closed
membership stays locked until a later check. A confirmed empty course with
no prior recorded sources completes with zero materials, including when the
listing contains only empty folders. An empty listing after sources were
recorded stays partial. Other sites continue after a refusal or provider
error. A shared sign-in prompt stops the run. Run `ntulearn status` for the last access
result. Compare `latest.json` with `logs/<attemptId>.json` beside `statePath`.

With a library, the watchdog leaves known videos, galleries, players and
the recording index for the weekly job. It may need to fetch an unlabelled
file once to identify it. The log counts deferred video attachments.
The morning receipt covers ordinary materials only.

## Weekly recordings

With a private library, `ntulearn weekly` checks enabled teaching sites,
including galleries, embedded players and attached recordings. A provider
without a reliable revision identifier may require another download to
check the bytes. Verified lessons still skip speech and board reading.
`visualLessons: false` excludes a site. A weekly import publishes its
own `weekly/latest.json` beside `statePath` and preserves each finished
attempt under `weekly/<attemptId>/`. Compare the SHA-256 of
`<siteId>.json` there with `recordingsSha256` in `run.json`.
A newer day or manual pull leaves this snapshot available for filing.
The `daily-status.json` and `weekly/status.json` summaries contain enabled
site identifiers, access, progress and the latest successful attempt time.
Match the attempt ID to the corresponding latest receipt first.

### Schedule and recovery

For manual use leave both jobs unloaded. With authorization, run
`ntulearn schedule-sites AB1234,AB1234-TUT` to replace the exact roster.
`ntulearn schedule-sites off` disconnects both jobs without deleting
anything. Neither command changes launchd.

On a Mac set to Singapore time, adapt the [daily job](config/com.jerome-group.ntulearn.watchdog.example.plist)
and [Saturday job](config/com.jerome-group.ntulearn.weekly.example.plist)
to your absolute installed command and private log paths. The command
must check the configured mount before using the library or scratch space.
Test `ntulearn health`, then bootstrap the chosen plist in the logged-in
user's launchd domain. Boot out just that label to pause it.

The 05:00 daily and 20:00 Saturday jobs use `watchdog-due` and `weekly-due`.
The additional 20-minute and 45-minute checks catch missed slots.
A settled slot returns `not-due` without contacting campus. One unattended
retry can recover an interrupted writer. Check `weekly.due` in
`ntulearn status` for an abandoned run. After two interruptions in a slot,
check the logs before starting a fresh attempt. For a sign-in failure, finish
`ntulearn login` and retry. After checking the reason for a failed job,
`ntulearn watchdog` or `ntulearn weekly` starts a fresh scheduled attempt.
A manual pull cannot satisfy either job. Pulling a scheduled site manually
can change its daily site receipt to `different-attempt`.

Academic OS can read `ntulearn.schedulePath` and
`ntulearn.weeklySchedulePath` at its 06:00 filing run. Point each at the
corresponding latest receipt after installing a compatible reader.
Rehearse the [isolated pair](.agents/skills/verify/features/manual-library.md).
Neither producer job invokes filing.

## Check a lecture against its notes

Open **Lecture note checks** in the library's `Recordings.html`. Each
suggestion quotes a transcript fragment and gives a possible reading,
a PDF page and a video frame time. The first time is the paragraph start.
Play the recording to check the words. The original TXT and lesson stay
unchanged. A later annotated PDF can add evidence to the same lecture.

This optional connection needs a visual reader, FFmpeg, Poppler
(`pdftotext` and `pdftoppm`) and Tesseract with English data on the job's
PATH. Set `lectureSources` in the private configuration. Use absolute paths
on the library volume and the exact site digests from the lecture folders'
`.ntulearn-site` files. Include only enabled teaching sites with a verified
`module`. Omit the object to disconnect. Previously saved checks stay on disk.

```json
{
  "lectureSources": {
    "feed": "/volume/private/Registered/lectures.json",
    "modulesRoot": "/volume/Modules",
    "siteIds": ["7692c3ad3540bb803c020b3aee66cd8887123234ea0c6e7143c0add73ff431ed"]
  }
}
```

Academic OS registers each file first. Its [v1 feed](src/notes/sources.ts)
identifies a PDF under the target's `10 Learning Materials/10 Lecture Materials/`
folder. A revision or annotation references an earlier edition. The reader
checks the site, target, file hash, frozen lesson, transcript and video.
It matches words locally, then checks the page against the frame or, for
sparse frames, the existing board description. Only up to five matched
page and frame pairs and nearby text go to the reader. A common week or
title is insufficient. A match may yield no safe correction.

Run `ntulearn review-notes` for a local comparison. The existing `weekly-due`
job also checks after a video run and on its 45-minute wake, even when the
video slot is settled. For prompt checks on registration, add `WatchPaths`
to that job's plist with an array containing the absolute path of the
private feed **directory**. A file change wakes the same job. The video
slot still controls campus access. The morning import never runs this reader.

Read `notes` in `ntulearn status`. Missing registrations or recordings wait.
Unmatched pairs and checks with no correction are counted separately.
Inspect `note-checks/status.json` beside `statePath` for failed or deferred
work. The [v1 result](src/notes/report.ts) in `note-checks/latest.json`
binds the exact feed bytes to the published checks. Use only matching
digests. Every check has its own file under `Recordings/<video hash>/Notes/`.
Restore altered inputs or preserve edits before retrying.

Checks draw on the same weekly media budget. They use at most eight
admissions and a 200,000-token threshold per week, subject to the lower
configured limits. Each pair can try once per 05:00 slot and twice per
week. The first attempt uses low effort. A retry uses `reviewEffort` when
configured. A completed comparison reuses the result on identical content.

## Verification profile

On 12 December 2026, @jerome-queck authorized lightweight verification for
this rebuild. CI checks types, formatting, the [offline journeys](.agents/skills/verify/features/README.md),
the protected template and PR commits for credentials. Local delivery also
checks exclusive publication with TLC.

See [AGENTS.md](AGENTS.md), [import safety](docs/import-safety.md),
[verification](.agents/skills/verify/SKILL.md), [Contributing](CONTRIBUTING.md)
and the [MIT license](LICENSE).
