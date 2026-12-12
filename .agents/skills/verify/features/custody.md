# Copy and verify

The agent runs `npm run pull -- KEY`. Check the result locally with
`npm run verify -- KEY`. Replay with `bin/ntulearn-agent drive custody`.
A same-length edit to a manifest entry must survive and fail verification. Inspect the previous
and current files, the receipt and the manifest. Check the suffix for a new
extensionless MP4. Keep ambiguous bytes and prior paths unchanged.

## Replay with a consumer

Pick a **new** absolute directory on approved temporary storage. Use a clean
install of this revision. The demo drives the actual launch command with a
synthetic campus. Advance one step at a time and read the output in place.

```sh
node scripts/demo.ts first "$DEMO" 2026-06-10T21:01:00.000Z
node scripts/demo.ts revised "$DEMO" 2026-06-10T21:02:00.000Z
node scripts/demo.ts refused "$DEMO" 2026-06-10T21:03:00.000Z
node scripts/demo.ts unread "$DEMO" 2026-06-10T21:04:00.000Z
node scripts/demo.ts recovered "$DEMO" 2026-06-10T21:05:00.000Z
node scripts/demo.ts repeat "$DEMO" 2026-06-11T21:01:00.000Z
```

Read `courses.json`, `runtime/latest.json` and the two mirrors under
`Modules/Y1S1/AB1234/`. Use the same clock for the consumer. Two sites share
a filename. Only the first revises its attachment and announcement. Refusal
on the second and unread announcements on both must exit 1. The demo exits
0 for these expected results. Count `/bbcswebdav/` requests in `requests.txt` for two initial transfers,
one revision transfer and none on repeat. Rebuild consumer state before
repeat and check retained work and stable identities.

## Local handoff for consumers

The standalone verifier checks site receipts, the Course.md binding and the
manifest-listed bytes. Use `npm run status` to inspect the separate schedule.


For a manual pull, pin the site, receipt and manifest. Read the files and
read the same receipt again. A manual pull has no schedule requirement.

For a scheduled pull, also read the schedule before and after the site.
Reject a change during the read. Validate [the schedule](../../../../src/schedule.ts)
against enabled and excluded configuration, SHA-256 of each private course ID,
and SHA-256 of each absolute physical destination. Hash the UTF-8 strings.
Require the current attempt, site, times and an exact manifest digest.
[The schemas](../../../../src/evidence.ts) define each field. Recheck bytes
for any material you use. Scope source identity by site. An edition has a
version and accepted digest. A path or equal bytes alone never identify it.

A partial receipt covers only accepted entries. Failed, refused and running
receipts have no current manifest. Keep previous work. Absence, legacy data
and old editions alone cannot establish withdrawal, enrollment or freshness.

[Scope and controls](../../additive-publication/SKILL.md)
