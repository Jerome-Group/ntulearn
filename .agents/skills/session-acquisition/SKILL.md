---
name: session-acquisition
description: Verify the saved-session startup outcomes and failure cleanup without authenticating.
---

# Session acquisition

The suite exercises the [session module](../../../src/ntulearn/session.mjs) with a substituted Chrome context. It covers ready startup, an encoded path refused before launching, failure with confirmed close, and unconfirmed cleanup. The real reader receives two synthetic membership
pages and refuses a repeated continuation. Dropping the continuation fails
its native witness. Skipping close fails the native startup witness. This scope leaves real navigation, token reload and SSO outside the fixture.

Run `node .agents/skills/verify/scripts/flow-proof.mjs session-discovery` and `shasum -a 256 -c .agents/skills/session-acquisition/source.sha256` from the checkout. Use isolated temporary storage. Review observed traces against the source when updating the bound inputs.
