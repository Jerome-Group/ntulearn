# NTULearn

Keep a private library of course materials, recordings and transcripts on
a mounted volume. The agent runs an authorized pull and checks what filed.
NTULearn is read-only upstream. Every new site starts disconnected.

## Manual import

| Installed command | Result |
| --- | --- |
| `ntulearn pull all` | Discover sites, check every saved site including archived ones, collect materials and media, then file mapped sites if Academic OS is configured. |
| `ntulearn pull AB1234` | Run the same import for one saved site. Use its exact key for a separate tutorial. |
| `ntulearn status` | See the scheduled roster and the latest manual attempt, current site, transfers, gaps and filing result. |
| `ntulearn health` | Check private profile permissions and mounted folders without opening Chrome. |
| `ntulearn verify all` | Check receipts, file hashes, source history and local video and transcript links offline. |

Repeat the same pull after an interruption or correction. A stopped batch
checks finished sites against its earlier receipts and bytes before resuming.
For a file interrupted during publication, it checks the saved source digest
against the file on disk before reusing it.
A fresh pull revisits the sites and retries filing even when no source changed.
Exit 75 means a writer is busy. Other nonzero results need attention. Check
the site results, `recordings.json` and the filing report beside `statePath`.
If one site has no current receipt, the importer files the others separately.
Refused sites, incomplete walks and online-only videos stay visible as gaps.
Preserve any local edits before repairing an invalid copy.

## Local files

Open `Recordings.html` in the library. Each course links its playable files
and text. The `file:` link near the top of a linked transcript opens the exact
video on the mounted Mac. Off the Mac the weekly text remains readable.
Academic OS owns module filenames and weekly placement. Undated material
stays in the private library.

Keep `Source editions/` and its `.ntulearn-editions` checksums with the
originals. If an earlier record goes missing, the pull stops for that site
until the record is restored. A stable site ID and
source ID identify a resource across reordering. A changed digest identifies
a new edition. Dated, stable attachment metadata allows local reuse after
verification. Without reliable evidence the importer fetches again. A change
invisible in the provider's metadata can escape detection.

The importer reads course pages, announcements, instructor topics and
attachments. It leaves grades, submissions and student replies alone.
It checks gallery pages, course videos, embedded players and recording
shares. It uses offered downloads and verified originals. Streaming access
alone leaves the video unresolved. Provider captions with gaps are drafts.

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

For a verified correction, keep `Reviewed.txt` under
`Recordings/<video SHA-256>/`. To resolve an uncertain meeting, record
evidence in the site's `recordings` entry keyed by video SHA-256. Use
`notes`, the actual Singapore `date`, teaching `week` and `purpose`. An
optional `weekStarts` array holds the 13 teaching Mondays in order.

For a previously downloaded original, verify its course, player, duration
and speech independently. Store the video as `Recordings/<player ID>/Original.mp4`.
Pin `entryId` in the matching digest entry with the evidence in `notes`.
For a confirmed room capture without a class, `nonTeaching: true` keeps
the video in the private index without creating a weekly transcript.

## Future scheduling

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
