# Working on the NTULearn importer

Apply `pstack:poteto-mode` for engineering. Define the user outcome, the smallest
change that delivers it, and how to verify it before editing.

The importer reads configured courses through the student's existing access
and writes to configured local destinations. It must never change NTULearn.
Use `npm ci --ignore-scripts` for offline tests and keep course content outside Git.
Read [import safety](docs/import-safety.md) before working on the live boundary.
The Owner runs live discovery, watchdog, sync, verification and renumbering.
The only browser diagnostic agents may run is a saved-session recheck after
an identity-provider timeout. Hand over when login requires human input.

## Start and close out

Check the working tree, local and GitHub branches, and worktrees at task start
and closeout. Each must have an owner and a current purpose. Confirm the intent
of dirty or untracked files. Commit intended changes, archive unfinished work,
or clear confirmed disposable output. After verifying delivery against protected
main, remove stale branches and worktrees only after recovering unique work
and evidence and checking jobs and services for dependencies. Record exceptions.
Keep owned work, temporary state, caches and evidence on verified external
storage where the host requires it.

## Put rules in code

Expose the safe operation as the easy call. Use directory names, types and
interfaces to make ownership and runtime boundaries visible. Enforce important
boundaries through types, lint, dependency rules or tests. When a correction
repeats, fix the API or add a deterministic check with an actionable failure.
Remove old workarounds that another agent could copy. Trace recurring failures
to their cause. Keep prose for intent, operation and decisions requiring
judgment. Remove prose that excuses or merely repeats a checkable constraint.

Invoke `pstack:architect` for consequential interfaces and
`pstack:figure-it-out` for a multi-stage migration. For a hard regression, use the
Poteto bug-fix playbook. Reproduce the symptom, test the cause and preserve a
check that catches it.

## Give agents a way to verify

Drive the changed offline journey with the [project verification skill](.agents/skills/verify/SKILL.md).
Use [additive publication](.agents/skills/additive-publication/SKILL.md)
when changing how bytes reach a destination. Keep browser and network
dependencies out of the unit suite. Verify course-folder writes under an
owned fixture, with the actual authenticated upstream left to the Owner.

Use the repository's normal entry points. Read its verify skill and one
feature-map entry before changing a feature. If either is missing, invoke
`pstack:create-verification-skill` for the affected journey. Give the agent
commands to start, inspect, drive and verify the project with isolated state.
Describe user entry points and expected observations in the feature map.
Use `pstack:maintain-verification-skill` when a journey changes.

Every subsystem must have a dedicated formal verification skill and a runnable,
source-bound statechart. Link them to the feature-map entry, agent CLI and
real verification journey. Create missing coverage with
`pstack:create-formal-verification-skill`. Use
`pstack:maintain-formal-verification-skill` when the implementation changes.
Check invariants, failure and recovery transitions, and a negative control.
Record bounds and replay counterexamples on the real entry point. Use
`pstack:statechart` to compare user-visible transitions with the running result.
Use an algorithm proof or generated interactions when they answer a property
the chart or a single run cannot. Keep formal, fixture and runtime results explicit.

Retain evidence from the exact source and running artifact. Record the action,
result and side effects. Use output, screenshots, traces or video as the
behavior requires. Spend verification time on consequential behavior before
adding process steps. Measure user outcomes and regressions alongside delivery
speed, and record verification time or cost when observable.

## Land and check the result

Open a small PR with the reason and verification evidence. Run local checks
first and keep hosted checks where they verify a concrete outcome. Queue
verified changes for automatic squash merge through protected main. Require
the project's actual checks on the current head and base, including a required
status from the verifier where verification runs locally. Read back the merged
tree and any release or deployment. Give release smoke checks and bounded
exploration the same driver. Automatically repair and land repeatable failures
only after the single-change loop reliably detects them. Keep credentials out
of Git and use issues when they help.
