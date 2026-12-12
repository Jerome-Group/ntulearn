---
name: session-acquisition
description: Check account boundaries, course identity and acquisition against synthetic browser responses.
---

# Session acquisition

Run `bin/ntulearn-agent formal session-discovery`.
[Sources](sources.txt) · [Suite](../../../test/acquisition.test.ts) · [Chart](session.mmd)

The session trace covers a sign-in prompt, one transient launch retry and
failed cleanup after copying two sites. The wrong-course control must reject
the ID before reading any content. Pagination checks a second page, foreign
origins and cycles. Playwright's launch boundary is simulated. These checks
cannot establish a valid account session or today's campus response format.
