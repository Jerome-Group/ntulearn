---
name: additive-publication
description: Check exclusive publication, original custody, edition recovery and local verification.
---

# Course file custody

Run `bin/ntulearn-agent formal custody` after [setup](../verify/SKILL.md).
[Sources](sources.txt) · [Native suite](../../../test/files.test.ts) · [Model](Publication.tla)

TLC explores three cooperative writers, two payloads and five initial
occupants. Replacing a claim must violate `FirstOccupantPreserved`. Truncation
must violate `SuccessfulBytesComplete`. Check the counterexample traces.
Compare the [one-writer projection](publication.mmd) with the exclusive
link, identical retry and conflicting retry. Native races check the winner's
inode and bytes. Stable parents and exclusive links are required. Crash
durability and hostile changes during filesystem operations remain outside
the model.

The [import trace](import.mmd) follows a site's accepted copy, refusal,
unread feed and recovery. The [CLI control](../../../test/import.test.ts)
must reject same-size edits. A separate [publication probe](../../../test/editions.test.ts)
changes one payload during the next transfer. Preserve the edit and withhold
the damaged entry. The [manual pull](../manual-library/SKILL.md) kills a
writer before and after linking its first PDF. The next pull checks the
pending digest before accepting the copy. This tests process exit only.
Check a new MP4 name against the payload and a retained path against
its recorded edition. The fixtures use local files and synthetic responses.
