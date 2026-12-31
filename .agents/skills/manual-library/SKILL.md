---
name: manual-library
description: Check a disconnected pull, verify a local video and its text, and replay a partial filing.
---

# Manual library

Run `bin/ntulearn-agent formal manual-library`.
[Sources](sources.txt) · [Pull](pull.mmd) · [Recording](recording.mmd) · [Lesson](lesson.mmd) · [CLI suite](../../../test/pull.test.ts)

The pull trace follows two synthetic sites through interruption, refusal and
recovery. A stopped batch can skip a site only if both materials and
media were complete. Repair the missing caption and the unread feed in
separate runs and check that each resume completes the site.

A missing edition record must block a repeat transfer even without a
current receipt, after a partial result and after a newer import replaces
the edition. Corrupting an earlier edition must fail the audit. A preview or a
tutorial site presented as the lecture site must fail the handoff. The recording
trace checks the corrected body, the visible Text link and the recovered file.
The lesson trace stops after writing the Markdown. Repeat the pull, change
the captions and run an isolated schedule. Expect one reading in total.
Check the private cue, the Markdown and TXT without timestamps, and the math
before the next exercise.
An edited figure, lost receipt or missing timing source must fail
until the exact bytes return.
Compare all three charts with the emitted edges. A retained non-class pair
must remain verifiable without entering the filing list. Both private Text
links and caption previews must omit cue labels. A repeat must preserve
the original speech file and refuse to replace an edited preview.
Follow a standard clip from an HTML attachment to its local video.
Repeating the pull must keep one Video link and skip transcription.
An unparseable or oversized HTML attachment leaves other media visible.
Reject a changed manifest or a same-length attachment edit.

The suite substitutes the campus and media commands. Verify account access,
the download controls, decoded audio and video, and the final weekly link in
an authorized manual run. A successful online play alone earns no local pair.

Check the [filing trace](filing.mmd) against the CLI.
With the consumer down, expect complete acquisition and failed filing.
Restore the launcher, set the campus fixture to interrupt any pull and run
`retry-filing`. Require the same attempt and source results, a matching
consumer receipt and complete status. Damage the PDF and require refusal.

Run `node scripts/empty-outline.ts` with Chrome for the [outline trace](outline.mmd).
The browser receives a synthetic page through local routing. A hidden empty
state or a conflicting item list must leave gallery coverage partial.

[Weekly trace](../watchdog-ownership/weekly.mmd) · [Usage probes](../../../test/budget.test.ts)

The weekly replay interrupts publication, retires a corrected attachment
and damages a pinned snapshot. Compare the prior bytes after recovery.
The usage probes cover a lost turn, same-slot manual weekly retry, a
malformed ledger, historical numeric limits and the Monday boundary. A synthetic receipt cannot measure actual model use or accuracy.
