---
name: additive-publication
description: Check exclusive course-file publication, import recovery and renumber claims with TLC and native probes.
---

# Course file custody

Run `bin/ntulearn-agent formal custody` from the checkout root.
[Source bindings](source.sha256) · [Required controls](controls.json)

Install Java 11+ and run `node .agents/skills/additive-publication/scripts/setup.mjs`
once for pinned TLA+ tools 1.7.4. Use `TLA2TOOLS_JAR` for an existing jar.
Inspect the printed `.scratch/formal-additive-*/run.json`, native outcomes,
staging cleanup, tool versions and TLC traces.

## Publication

[Publication.tla](Publication.tla) checks three cooperative writers, two
payloads and one path, initially absent, file A, another file, directory or
symlink. Preserve the first occupant’s kind, identity and bytes. Every
successful publication must contain the requested bytes.

| Action | Source operation |
| --- | --- |
| Inspect, Read, Reinspect, Reread | `identicalOrAbsent` separates `lstat` and `readFile`. Only ENOENT indicates absence. |
| Stage | `writeWithoutReplacing` stages privately through `writeAtomically`. |
| Claim | `link` creates the destination exclusively. EEXIST requires reinspection. |
| Cleanup | Remove only the writer’s partial. |

Compare [publication outcomes](publication.mmd) with native races and
occupied paths. `replacement-claim` must violate `FirstOccupantPreserved`
and replace A’s bytes. `truncation-stage` must violate `SuccessfulBytesComplete`
and lose the final newline. Inspect [function fingerprints](coverage.json)
and filesystem import diffs before accepting a source change.

Assume unique staging names, stable parents, normal completion and native
exclusive links. The model excludes external mutation, crashes, durability,
liveness and other callers of `writeAtomically`.

## Import and renumber

[The CLI fixture](import.mmd) exercises missing files, unread announcements,
repeated sync, movement, conflicts and presence after an edit.
[Renumber](renumber.mmd) checks one proved move, an occupied target and an
unproved capture. `admit-unproved-bytes` must fail the capture witness.
These are separate filesystem checks. They leave concurrent same-inode
writes and live Drive outside the proof.

Sync commit `b36378b1ad514edc91e7ea1c9687a1eafdba69eb`.
