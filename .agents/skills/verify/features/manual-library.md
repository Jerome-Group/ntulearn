# Manual pull and filing

Run `bin/ntulearn-agent drive manual-library`. The agent starts `pull all`
with two disabled sites. Read `status` after the simulated interruption.
Resume with a recovered caption or an available announcements feed. A site
with either gap must be read again, without transferring the PDF again.
Check that a completed site with intact files skips the second read.
Repeat the pull and check `verify all`. The first revision transfers once.
The prior edition must remain readable. A replay through the isolated
scheduled entry point selects only the single opted-in site. When a site
becomes readable, run a manual pull and follow its new library link. Keep a local edit
intact if it blocks the index update. After a partial import, remove an older
source record. Require a failed offline check and zero repeat downloads.
Restore the record and verify reuse. Stop the writer on each side of the
first PDF link. Recover the PDF only when its bytes match the pending
record. An annotation must survive the retry.

In the attached media case, check the player in the HTML file and the
two external references. Open the private video link on both pulls.
Expect one local match, no transcript pair and no reader call. Add an
oversized or deeply nested HTML file. Expect partial coverage with the
same playable clip. A repeat must reuse all three files.

Open the synthetic index and compare the recording and source hashes with
`recordings.json`. Follow the Text link for a private clip and the preview
for a gallery entry without video. Check for spoken times and gap notices
without cue labels. Preserve the timed originals and any edited preview.
Move the linked text aside. Verification must fail and
resuming the pull must recreate the missing copy. A successful filing needs
the expected site identity, current receipt and manual result. Check the
exit code and the gaps. Reopen the filed copy through the consumer.

Use `node scripts/pair.ts "$NEW_ABSOLUTE_DIRECTORY"` to produce first and
revised pairs for an independent reader. Pin site IDs `one` and `two` to
`AB1234` and `AB1234-TUT` in `Y1S1/AB1234`. Verify both versions of
Tutorial 7 for Week 8. Reopen the same result and check that no extra copy
appears. Swap the sites and require rejection before writing.

Add `--lesson` to the pair command in a fresh directory to exercise an
eight-second triangle tutorial. Install FFmpeg with libx264 and ffprobe
for this variant. Compare the Markdown equation, quoted speech, figure
digest and weekly links after the caption edit. Check both readable files
for cue times. Only the private alignment source should have them. The
synthetic reader must run exactly once per library. The CLI suite also
interrupts a lesson before its receipt. Verify rejection and recovery of
an edited figure and a missing timing source.

Read `future/runtime/latest.json` beside `future/courses.json`. This fixture
uses 05:01 SGT on 12 December 2026. Run the isolated consumer at 06:00 SGT
on that day. The opted-in site IDs, verified paths and source digests must
match the revised manual result. A repeat must leave the filed copies intact.

[Scope and controls](../../manual-library/SKILL.md)

Check the [filing trace](../../manual-library/filing.mmd) against the CLI.
With the consumer down, expect complete acquisition and failed filing.
Restore the launcher, set the campus fixture to interrupt any pull and run
`retry-filing`. Require the same attempt and source results, a matching
consumer receipt and complete status. Damage the PDF and require refusal.

With Chrome installed, run `node scripts/empty-outline.ts` offline.
Only a visible empty course with no listed items confirms an absent gallery.
A gallery with zero entries is a separate result.

Use the [weekly trace](../../watchdog-ownership/weekly.mmd) and the
`mixed`, `outage` and `unchanged` examples in the same pair output.
Compare the Saturday `weekly/latest.json` and the following daily
`latest.json`. In `unchanged` only the weekly attempt prepared the
lesson. Check the consumer after a day with zero ordinary transfers.
Inspect the private index independently, even if the consumer is offline.
