---
name: schema-admission
description: Verify NTULearn schema discovery and fail-closed important-flow coverage.
---

# Schema admission

Use for changes to the [schema driver](../../../bin/ntulearn-agent) or [profile](../../../repo-schema.json). The proof invokes the normal schema command on a fresh tracked checkout, admits the source-bound status owner without a chart, then rejects removal of the required renumber chart. It checks these two profile shapes.

Run `python3 -B .agents/skills/verify/scripts/schema-proof.py` and `shasum -a 256 -c .agents/skills/schema-admission/source.sha256` from the checkout. Use isolated temporary storage. Review observed traces against the source when updating the bound inputs.
