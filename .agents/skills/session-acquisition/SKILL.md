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
origins and cycles. The collection check admits position `-1` and rejects
lower or fractional positions. The WebDAV check follows a same-path redirect
in a fresh request context and rejects a second origin change before sending
the next request. The tests simulate Playwright. They cannot establish a
valid account session or today's campus response format.
