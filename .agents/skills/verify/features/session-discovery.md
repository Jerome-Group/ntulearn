# Session and discovery

## Sub-features

Sign-in, browser cleanup and paginated site membership.

## How to get to it (user POV)

The Owner runs `npm run login` with a private profile, followed by
`npm run discover`. Discovery works with an empty `courses` list.

## Driving it with drive.mjs

`bin/ntulearn-agent drive session-discovery` expects both commands to exit 1
with the configuration-copy action and an empty fixture.
`formal session-discovery` drives login and discovery with synthetic browser
responses. Expect both membership pages, rejection of a cycle and confirmed
closure. A failed close must report uncertainty.

## Gotchas

Pressing Enter ends the login window. It cannot establish usable access.
Follow [import safety](../../../../docs/import-safety.md#protect-access)
after a timeout. A missing membership does not establish an empty course.
