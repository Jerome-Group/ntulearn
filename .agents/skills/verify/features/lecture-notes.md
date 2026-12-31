# Check a lecture against its notes

Run `bin/ntulearn-agent drive lecture-notes`. The CLI uses synthetic files
and local substitutes for campus, media, PDF, OCR and reader commands.

1. Run `review-notes` before registration and with a registered PDF but no
   lecture. Expect waiting and zero calls. Add a frozen lecture, repeat with
   a scanned annotation, then repeat unchanged. Expect one call, one more,
   then zero. Compare both original files byte for byte.
2. Try a different document with the same week or terms. Inspect the unmatched
   count. Switch sites, remove the parent edition or edit a linked check.
   Require no new calls or unverified links.
3. Run `weekly-due` on a settled slot and add a registration. Require the
   same slot and no campus traffic. Read the comparison count separately
   from daily and weekly freshness. Remove the feed and reopen a saved link.
4. Reject an unsupported comparison and inspect the ledger. Retry in the
   same slot with valid evidence. Expect one more attempt and reuse on an
   identical replay. See the [bounded controls](../../lecture-notes/SKILL.md).

With authorized local media, inspect the printed page, handwritten marks,
matching frame and audio at the cited paragraph. Check the Video, Lesson
and Check links in the library index and run `ntulearn verify KEY`.
Compare registration, lesson, text and check digests again at the consumer.
Keep material and model responses out of fixtures and Git.
