---
name: lecture-notes
description: Verify that registered PDFs and late annotations only add supported checks to the right recording.
---

# Registered lecture notes

Run `bin/ntulearn-agent formal lecture-notes`. Compare the [chart](review.mmd) with
the emitted transitions from the [CLI suite](../../../test/notes.test.ts).
Check the [source bindings](sources.txt) and [journey](../verify/features/lecture-notes.md).

The two-edition model enumerates both feed orders and all 32 combinations
of enablement, visual eligibility, pinned site, target and parent link.
A wrong target must exclude both versions. A missing parent must exclude
the child. Duplicates and cycles must fail closed. The CLI controls change
a PDF, timing evidence and a review in place. Each must prevent publication
of the affected check and preserve the edited bytes. Restore exact inputs
and require reuse. A fabricated quotation must fail independently of the
match score. A concurrent slot owner must prevent a second reader. Recheck the
[retry trace](retry.mmd) after an unsupported output. Accept a valid retry
in the same slot, then reuse the accepted comparison.
Check that attempts in the shared ledger can exceed the earlier threshold.

The native checks cover one lecture and a bounded retry history. They
substitute local tools and the account. Check real imports, playback,
model usage, the file notification and the installed jobs separately.
