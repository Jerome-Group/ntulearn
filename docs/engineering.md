# Local engineering guide

Use the repo-specific section of [AGENTS.md](../AGENTS.md) for the exact CLI,
feature map, verify skill, dependencies and operation commands. Load Pstack by
name from the host's installed skill catalog. Run the same repo commands
directly if the host lacks Pstack. Keep repo-owned instructions and command
dependencies available in this checkout.

## Checkout and dependency upkeep

Record branch tips and attribute dirty or diverged work before pruning. Use
the repo's lifecycle command where available. Otherwise fetch and prune its
remote, fast-forward the clean default branch and start from that exact
revision. Keep one work branch per active PR. Save a recovery point and
verify its contents before retiring work with unique changes. Read back
branch removal in local Git and on GitHub, check worktree removal and sync
clean main to its protected remote after delivery.

Review dependency updates in the affected ecosystem. Group compatible routine
version updates and set a small concurrent PR limit in Dependabot. Prioritize
security updates and keep their route available. Exercise the commands or
workflows that use the changed dependencies before delivery. Update README if
its instructions or described behavior changed.

## First runnable change

Choose one normal product entry point and one visible outcome. Run it with
isolated state, including the ordinary build, setup or migration steps. Deliver
the repository's driver, feature entry and discoverable verify skill with the
same change. Include runnable commands to start the product, inspect its
state, drive the action, and verify the result from a fresh read. Add a control
that leaves the product apparently healthy but violates the expected outcome.
Run both cases. Record the driver, inputs, outputs and tool prerequisites.
Use the product's own CLI and procedures as its capabilities grow.
Record the schema, profile, coverage, proof format and pointers to the CLI,
map, verify skill and subsystem checks in versioned repo files.

## Formal and runtime evidence

Inventory real subsystems from the shipped entry points. Assign each one a
dedicated formal skill and a runnable suite linked to exact source. Choose
a model or proof for the property's shape. A statechart belongs to an important
flow, which can cross several subsystems. Include a named negative control
for each suite. Require the expected invariant or property to fail, without
crediting a missing tool or unrelated error as a control. Record the bounds,
assumptions, tool versions and verified source. Replay important transitions
and counterexamples through the ordinary product commands. Report unreachable
edges, skipped checks, divergence and runtime limits. Preserve evidence from
the prior verified revision when a required run is blocked.

Observe data, side effects, recovery, and command exit status. Capture
structured output or traces for data and service checks. Use screenshots
or video where the claim concerns rendered or interactive behavior. Check
the revision the normal installed or deployed entry point actually serves
after landing. Keep evidence on the reviewed head and base, the protected
squash result, and the running artifact. Record time spent on local
verification separately from time spent merging and reading back delivery.

## Template integrity

Run the guard in this repository with Python 3 and Git. Supply full commit
IDs from the reviewed candidate and protected base. Execute the guard from
the protected base even when the candidate edits or removes its local copy.

```sh
guard=$(git --no-replace-objects show "$BASE:bin/check-template") &&
  python3 -B - --base "$BASE" --head "$HEAD" <<EOF_GUARD
$guard
EOF_GUARD
```

The guard checks committed Git objects and works offline. It keeps the
shared text and marker positions in the four named files, keeps the guard
and this guide, and compares LICENSE with the protected base. The designated
sections can contain local instructions. Preserve the opening and closing
comments as their own lines and keep each exactly once.

For first adoption or an intentional baseline upgrade, independently review
the canonical seed tree and obtain that exact tree locally. Read the guard
from the protected base if present, or from the reviewed seed on first
adoption. Add `--template-tree TREE` to the trusted invocation. Record the
reviewed tree ID beside the exact candidate proof.

Start a fresh AGENTS.md from a verbatim copy of the complete approved file.
Read the old AGENTS.md only to extract every instruction genuinely specific
to this repository. Add those instructions only inside the new copy's
existing repository-specific section. Review every designated insert, agent
instruction file, and linked guide. Delete inherited common rules from
local content, including duplicates, paraphrases, and conflicts. Exercise
the retained procedures before delivery. The guard checks the shared text
and file identities.

An intentional licensing decision can separately supply `--license-tree TREE`,
using the LICENSE in that independently approved tree. Use protected operator
inputs for these options. During ordinary changes, the protected base
supplies both the shared text and the last recorded license choice.

Make the guard part of the repo's own reviewed delivery path. A mere success
message from a candidate copy does not establish admission. Keep evidence
of the exact inputs and the protected invocation.
