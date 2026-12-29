# NTULearn

Keep a private library of course materials, recordings and transcripts on
a mounted volume. The agent runs an authorized pull and checks what filed.
NTULearn is read-only upstream. Every new site starts disconnected.

NTULearn produces the transcript. Academic OS organizes the finished
files, protects local edits and owns morning maintenance. A manual pull
runs the whole workflow. It never enables a scheduled course.

## Manual import

| Installed command | Result |
| --- | --- |
| `ntulearn pull all` | Discover sites, check every saved site including archived ones, collect materials and media, then file mapped sites if Academic OS is configured. |
| `ntulearn pull AB1234` | Run the same import for one saved site. Use its exact key for a separate tutorial. |
| `ntulearn retry-filing` | Check the latest finished manual pull and retry Academic OS filing from disk without opening Chrome or running speech or vision. |
| `ntulearn status` | See the scheduled roster and the latest manual attempt, current site, transfers, gaps and filing result. |
| `ntulearn health` | Check private profile permissions and mounted folders without opening Chrome. |
| `ntulearn verify all` | Check receipts, file hashes, source history and local video and transcript links offline. |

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
check reports no link. The materials check still flags a site with no sources.
An unfinished outline stays unresolved.

It checks gallery pages, course videos, embedded players and recording
shares. It reads verified HTML attachments as text to find supported
players. If an HTML attachment exceeds 16 MiB or cannot be parsed, the
report names it and the scan continues with other media. The importer
uses offered downloads and verified originals. Streaming access alone
leaves the video unresolved.

## One lesson per recording

With `visualReader` configured, a manual pull automatically reads the board
in lectures, tutorials, reviews and related teaching videos. It selects
frames across the recording and sends them with nearby captions to the
configured model. The lesson pairs quoted speech with the visible steps
and selected diagrams. The Markdown and linked TXT omit timestamps.
Private cues align the speech with the board. Brief changes between
sampled frames may be missing.

Use a Markdown editor with math enabled. Inline expressions use `$...$`.
Display equations use `$$` on separate lines. An exercise label belongs
in the following paragraph so it stays visible beside the question.

The importer uses supplied captions, including uncertain words. It marks
long gaps and runs local speech recognition only when text is absent.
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
visual reader, manual imports can still produce plain text.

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
membership stays locked until a later check. An empty source list stays
partial. Other sites continue after a refusal or provider error. A shared
sign-in prompt stops the run. Run `ntulearn status` for the last access
result. Compare `latest.json` with `logs/<attemptId>.json` beside `statePath`.

Daily work skips gallery pages, players, known new video downloads and the
recording index. It can verify existing attachments and fetch a file whose
type becomes known only after download. The log counts deferred video
attachments. The morning receipt says nothing about recording freshness.

### Setup

Leave the watchdog unloaded for manual use. With explicit authorization,
`ntulearn schedule-sites AB1234,AB1234-TUT` replaces the scheduled roster
with verified mapped sites. `ntulearn schedule-sites off` clears it. Neither
command runs an import or changes a system job. An empty roster returns
`disconnected` without opening Chrome or producing missing-site alarms.

A future installation needs a guarded
[05:00 Singapore time job](config/com.jerome-group.ntulearn.watchdog.example.plist).
For Academic OS, activate the corresponding semesters and point
`ntulearn.schedulePath` at the producer’s `latest.json` beside `statePath`.
Its 06:00 Singapore time run checks the scheduled receipts.
Only `watchdog` writes the scheduled `latest.json`. A manual pull cannot
satisfy a scheduled run. Pulling a scheduled site again replaces its site
receipt. The older scheduled check then reports `different-attempt`.
Rehearse both paths with the
[isolated pair](.agents/skills/verify/features/manual-library.md).

## Verification profile

On 12 December 2026, @jerome-queck authorized lightweight verification for
this rebuild. CI checks types, formatting, the [offline journeys](.agents/skills/verify/features/README.md),
the protected template and PR commits for credentials. Local delivery also
checks exclusive publication with TLC.

See [AGENTS.md](AGENTS.md), [import safety](docs/import-safety.md),
[verification](.agents/skills/verify/SKILL.md), [Contributing](CONTRIBUTING.md)
and the [MIT license](LICENSE).
