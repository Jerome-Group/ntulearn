import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { CourseRefused, openClient, SessionRequired } from "../src/ntulearn/client.ts";
import { topicFile } from "../src/ntulearn/discussion.ts";
import { openLoginWindow } from "../src/ntulearn/session.ts";
import { readSite } from "../src/sync/expected.ts";
import { reason } from "../src/sync/import.ts";
import { demo } from "./support/demo.ts";
import { checkChart } from "./support/flow.ts";
import { chromium, request } from "playwright";
import type { APIRequestContext } from "playwright";

const CAMPUS = "https://ntulearn.ntu.edu.sg";
const FILE_HOST = "https://alt-0123456789abc.blackboard.com";
const SITE = "/learn/api/v1/courses/site";
const SYNTHETIC_TOKEN = "synthetic-xsrf";
const ANNOUNCEMENT = "/bbcswebdav/internal/courses/SYN101/announcements/news";
const course = { id: "site", displayId: "SYN101", displayName: "Synthetic" };

type Reply = {
  status?: number;
  data?: unknown;
  headers?: Record<string, string>;
  body?: string;
  readError?: boolean;
};
type Request = {
  address: URL;
  authenticated: boolean;
  headers?: Record<string, string>;
  token?: string;
  maxRedirects?: number;
};
type RequestOptions = Parameters<APIRequestContext["get"]>[1];

async function browser(
  t: TestContext,
  reply: (request: Request) => Reply,
  startup: { fail?: boolean; failClose?: boolean; idp?: boolean } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "ntulearn-acquisition-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profile = join(root, "profile with spaces");
  const requests: Request[] = [];
  const disposed: string[] = [];
  const state = { closed: 0, launched: 0, fileContextsClosed: 0 };
  const fileContextOptions: Parameters<typeof request.newContext>[] = [];
  const get = (authenticated: boolean) => async (raw: string, options: RequestOptions) => {
    const record = {
      address: new URL(raw),
      authenticated,
      headers: options?.headers,
      token: options?.headers?.["X-Blackboard-XSRF"],
      maxRedirects: options?.maxRedirects,
    };
    requests.push(record);
    const answer = reply(record);
    const status = answer.status ?? 200;
    return {
      status: () => status,
      ok: () => status >= 200 && status < 300,
      url: () => raw,
      headers: () => answer.headers ?? {},
      json: async () => {
        if (answer.readError) throw new Error("fixture-secret");
        return answer.data;
      },
      body: async () => Buffer.from(answer.body ?? ""),
      dispose: async () => disposed.push(raw),
    };
  };
  t.mock.method(
    request,
    "newContext",
    async (...options: Parameters<typeof request.newContext>) => {
      fileContextOptions.push(options);
      return {
        get: get(false),
        async dispose() {
          state.fileContextsClosed++;
        },
      };
    },
  );
  type Capture = (request: { headers(): Record<string, string>; url(): string }) => void;
  t.mock.method(chromium, "launchPersistentContext", async (path: string) => {
    assert.equal(path, profile);
    state.launched++;
    let capture: Capture | undefined;
    const page = {
      on(name: string, handler: Capture) {
        assert.equal(name, "request");
        capture = handler;
      },
      async goto() {
        if (startup.fail) throw new Error("https://synthetic.test/?password=fixture-secret");
        capture?.({
          headers: () => ({ "x-blackboard-xsrf": "outside-token" }),
          url: () => "https://example.test/foreign",
        });
        capture?.({
          headers: () => ({ "x-blackboard-xsrf": SYNTHETIC_TOKEN }),
          url: () => CAMPUS + "/learn",
        });
      },
      url: () => (startup.idp ? "https://idp.ntu.edu.sg/private?token=secret" : CAMPUS),
      async waitForURL() {
        if (startup.idp) throw new Error("synthetic timeout");
      },
    };
    return {
      pages: () => [page],
      request: { get: get(true) },
      async close() {
        state.closed++;
        if (startup.failClose) throw new Error("fixture-secret");
      },
    };
  });
  return { profile, requests, disposed, state, fileContextOptions };
}

test("reads multiple membership pages without leaking or retaining responses", async (t) => {
  const fixture = await browser(t, ({ address, token, maxRedirects }) => {
    assert.equal(address.origin, CAMPUS);
    assert.equal(token, SYNTHETIC_TOKEN);
    assert.equal(maxRedirects, 0);
    if (address.pathname.endsWith("/users/me")) return { data: { id: "student" } };
    if (address.pathname === "/next")
      return {
        data: {
          results: [
            { course: { id: "second" } },
            { courseId: "third", course: { id: "third", effectiveAvailability: false } },
          ],
        },
      };
    assert.equal(address.pathname, "/learn/api/v1/users/student/memberships");
    return address.search === "?offset=1000"
      ? { data: { results: [], paging: { nextPage: "/next" } } }
      : {
          data: {
            results: [{ course: { ...course, effectiveAvailability: { available: "Yes" } } }, {}],
            paging: { nextPage: "?offset=1000" },
          },
        };
  });
  const client = await openClient(fixture.profile);
  try {
    const membership = await client.listCourses();
    assert.deepEqual(
      membership.map((entry) => [entry.id, entry.available]),
      [
        ["site", "Yes"],
        ["second", null],
        ["third", false],
      ],
    );
    assert.equal((await stat(fixture.profile)).mode & 0o777, 0o700);
    assert.deepEqual(
      fixture.disposed,
      fixture.requests.map(({ address }) => address.href),
    );
  } finally {
    await client.close();
  }
  assert.equal(fixture.state.closed, 1);
});

test("reports invalid membership identities and returns other courses across pages", async (t) => {
  const fixture = await browser(t, ({ address }) => {
    if (address.pathname.endsWith("/users/me")) return { data: { id: "student" } };
    if (!address.searchParams.has("offset"))
      return {
        data: {
          results: [
            { courseId: "missing" },
            { courseId: "outer", course: { id: "first" } },
            {
              courseId: "first",
              course: {
                id: "first",
                displayId: " ",
                displayName: null,
                effectiveAvailability: "Yes",
              },
            },
          ],
          paging: { nextPage: "?offset=1000" },
        },
      };
    return {
      data: {
        results: [
          { course: { id: "first", displayName: "Duplicate" } },
          { course: { id: "invalid/path" } },
          { courseId: 42, course: { id: "third" } },
          null,
          {
            courseId: "second",
            course: {
              id: "second",
              displayId: "SYN102",
              displayName: "   ",
              effectiveAvailability: { detail: "unknown" },
            },
          },
        ],
      },
    };
  });
  const client = await openClient(fixture.profile);
  try {
    assert.deepEqual(await client.listMemberships(), {
      courses: [
        {
          id: "first",
          displayId: undefined,
          displayName: undefined,
          available: "Yes",
          url: CAMPUS + "/ultra/courses/first/outline",
        },
        {
          id: "second",
          displayId: "SYN102",
          displayName: undefined,
          available: null,
          url: CAMPUS + "/ultra/courses/second/outline",
        },
      ],
      issues: [
        "Membership row 1 has a missing or invalid course identity.",
        "Membership row 2 has mismatched course identities.",
        "Membership row 4 has a duplicate course identity.",
        "Membership row 5 has a missing or invalid course identity.",
        "Membership row 6 has a missing or invalid course identity.",
        "Membership row 7 has a missing or invalid course identity.",
      ],
    });
  } finally {
    await client.close();
  }
});

test("rejects bad pagination before issuing another request", async (t) => {
  let nextPage: unknown;
  const fixture = await browser(t, ({ address }) => {
    if (address.pathname.endsWith("/users/me")) return { data: { id: "student" } };
    return { data: { results: [], paging: { nextPage } } };
  });
  const client = await openClient(fixture.profile);
  try {
    for (nextPage of [
      0,
      " ",
      "https://foreign.test/next",
      FILE_HOST + "/next",
      "/learn/api/v1/users/other/memberships",
      "/webapps/login",
      "#cycle",
    ]) {
      const count = fixture.requests.length;
      await assert.rejects(client.listCourses(), /invalid/);
      assert.equal(fixture.requests.length, count + 2);
      assert.equal(fixture.disposed.length, fixture.requests.length);
    }
  } finally {
    await client.close();
  }
});

test("walks Ultra folders, keeps copied Markdown bytes and recovers the attached file", async (t) => {
  const fixture = await browser(t, ({ address }) => {
    const { pathname, search } = address;
    if (pathname === SITE) return { data: course };
    if (pathname === SITE + "/announcements") {
      if (search === "?offset=1000") return { status: 403 };
      return {
        data: {
          results: [
            {
              id: "news",
              title: "Review",
              createdDate: "2026-03-01T09:00:00.000Z",
              body: {
                displayText: `<p>See <a href="${ANNOUNCEMENT}/Review.pdf">review</a></p>`,
                rawText: `<a href="${ANNOUNCEMENT}/Other.pdf"></a><a href="${ANNOUNCEMENT}/x%2Fbad.pdf">bad</a>`,
              },
            },
          ],
          paging: { nextPage: "?offset=1000" },
        },
      };
    }
    if (pathname === SITE + "/conversations") return { status: 404 };
    if (pathname.endsWith("/ROOT/children"))
      return {
        data: {
          results: [
            {
              id: "folder",
              title: "Week 1",
              position: 0,
              contentHandler: "resource/x-bb-lesson",
              contentDetail: { "resource/x-bb-lesson": { isFolder: true } },
            },
          ],
        },
      };
    if (pathname.endsWith("/folder/children"))
      return {
        data: {
          results: [
            {
              id: "page",
              title: "Handout",
              position: -1,
              contentHandler: "resource/x-bb-file",
              body: {
                displayText:
                  '<p>Details</p><a data-bbfile="{&quot;fileName&quot;:&quot;embed.pdf&quot;,&quot;resourceUrl&quot;:&quot;/old&quot;}" href="/bbcswebdav/xid-2">Extra</a>',
              },
            },
          ],
        },
      };
    if (pathname.endsWith("/contents/page"))
      return {
        data: {
          id: "page",
          title: "Handout",
          contentDetail: {
            "resource/x-bb-file": {
              file: {
                permanentUrl: "/bbcswebdav/xid-1",
                fileName: "handout.pdf",
                fileId: "attachment-1",
                fileSize: 100,
              },
            },
          },
        },
      };
    assert.fail("Unexpected synthetic path");
  });
  const client = await openClient(fixture.profile);
  try {
    const { files, unread } = await readSite(client, "site");
    assert.deepEqual(unread, ["announcements", "conversations"]);
    assert.deepEqual(
      files.map((file) => [file.kind, file.path]),
      [
        ["course", "Course.md"],
        ["page", "01 Week 1/00 Handout.md"],
        ["attachment", "01 Week 1/00 handout.pdf"],
        ["attachment", "01 Week 1/00 embed.pdf"],
        ["announcement", "Announcements/2026-03-01 Review.md"],
        ["attachment", "Announcements/news/Review.pdf"],
        ["attachment", "Announcements/news/Other.pdf"],
      ],
    );
    const page = files.find((file) => file.kind === "page");
    assert.equal(page?.kind, "page");
    assert.equal(
      page.content,
      "# Handout\n\n## Content\n\nDetails\n\n[Extra](/bbcswebdav/xid-2)\n",
    );
    const attachments = files.filter((file) => file.kind === "attachment");
    assert.deepEqual(attachments[0]?.attachment, {
      fileId: "attachment-1",
      fileSize: 100,
      fileName: "handout.pdf",
      resourceUrl: "/bbcswebdav/xid-1",
    });
    assert.equal(attachments[1]?.attachment.resourceUrl, "/bbcswebdav/xid-2");
    assert.equal(attachments.at(-1)?.itemId, "announcement:news");
    assert.equal(fixture.disposed.length, fixture.requests.length);
  } finally {
    await client.close();
  }
});

test("rejects lower and fractional content positions without exposing the row", async (t) => {
  let position: number;
  const fixture = await browser(t, ({ address }) => {
    if (address.pathname === SITE) return { data: course };
    return {
      data: {
        results: address.pathname.endsWith("/children")
          ? [{ id: "synthetic-private-id", title: "Synthetic private title", position }]
          : [],
      },
    };
  });
  const client = await openClient(fixture.profile);
  try {
    for (position of [-2, -0.5, 0.5]) {
      await assert.rejects(readSite(client, "site"), (error) => {
        assert.equal(
          reason(error),
          "NTULearn returned invalid collection rows. Check for an upstream content format change.",
        );
        return true;
      });
    }
  } finally {
    await client.close();
  }
});

test("checks exact course identity before the rest of the walk", async (t) => {
  let answer: Reply = { data: { ...course, id: " site" } };
  const fixture = await browser(t, () => answer);
  const client = await openClient(fixture.profile);
  try {
    await assert.rejects(readSite(client, "site"), /invalid course/);
    answer = { data: { ...course, id: "other" } };
    await assert.rejects(readSite(client, "site"), /different course/);
    answer = { status: 403 };
    await assert.rejects(readSite(client, "site"), CourseRefused);
    answer = { status: 401 };
    await assert.rejects(readSite(client, "site"), SessionRequired);
    answer = { readError: true };
    await assert.rejects(readSite(client, "site"), { message: "NTULearn returned invalid JSON." });
    assert.equal(fixture.requests.length, 5);
    assert.equal(fixture.disposed.length, 5);
  } finally {
    await client.close();
  }
});

test("follows campus file redirects, never sends a token and rejects unexpected HTML", async (t) => {
  let answer: Reply = { status: 302, headers: { location: "?original=1" } };
  const fixture = await browser(t, ({ address, token, maxRedirects }) => {
    assert.equal(address.origin, CAMPUS);
    assert.equal(token, undefined);
    assert.equal(maxRedirects, 0);
    return address.search ? { body: "%PDF-synthetic" } : answer;
  });
  const client = await openClient(fixture.profile);
  const attachment = { resourceUrl: "/bbcswebdav/xid-file", fileName: "handout.pdf" };
  try {
    assert.deepEqual(await client.download(attachment), Buffer.from("%PDF-synthetic"));
    answer = { status: 302, headers: { location: "https://example.test/?token=fixture-secret" } };
    await assert.rejects(client.download(attachment), /unsupported attachment redirect/);
    answer = { status: 302, headers: { location: "https://idp.ntu.edu.sg/?token=fixture-secret" } };
    await assert.rejects(client.download(attachment), SessionRequired);
    answer = { body: "<p>Synthetic</p>", headers: { "content-type": "Text/HTML; charset=UTF-8" } };
    await assert.rejects(client.download(attachment), /web page/);
    assert.equal(
      (await client.download({ ...attachment, fileName: "notes.html" })).toString(),
      "<p>Synthetic</p>",
    );
    await assert.rejects(
      client.download({ resourceUrl: "https://user@ntulearn.ntu.edu.sg/file" }),
      /invalid campus address/,
    );
    assert.equal(fixture.requests.length, 6);
    assert.equal(fixture.disposed.length, 6);
  } finally {
    await client.close();
  }
});

test("downloads a bound WebDAV attachment in a fresh request context", async (t) => {
  const path = "/bbcswebdav/synthetic/xid-file";
  const delivery = "/bbcswebdav/synthetic/content/file?signed=second";
  const foreign = FILE_HOST + path + "?signed=first";
  const fixture = await browser(t, ({ address }): Reply => {
    if (address.origin === CAMPUS) return { status: 302, headers: { location: foreign } };
    if (address.href === foreign) return { status: 302, headers: { location: delivery } };
    assert.equal(address.href, FILE_HOST + delivery);
    return { body: "%PDF-synthetic", headers: { "content-type": "application/pdf" } };
  });
  const client = await openClient(fixture.profile);
  try {
    const source = path + "?campus=private-fixture";
    assert.deepEqual(
      await client.download({ resourceUrl: source, fileName: "file.pdf" }),
      Buffer.from("%PDF-synthetic"),
    );
    assert.deepEqual(fixture.fileContextOptions, [[]]);
    assert.deepEqual(
      fixture.requests.map(({ address, authenticated, headers, maxRedirects }) => [
        address.href,
        authenticated,
        headers,
        maxRedirects,
      ]),
      [
        [CAMPUS + source, true, undefined, 0],
        [foreign, false, undefined, 0],
        [FILE_HOST + delivery, false, undefined, 0],
      ],
    );
    assert.deepEqual(fixture.disposed, [CAMPUS + source, foreign, FILE_HOST + delivery]);
    assert.equal(fixture.state.fileContextsClosed, 1);
  } finally {
    await client.close();
  }
});

test("refuses unsupported WebDAV handoffs without making another request", async (t) => {
  const path = "/bbcswebdav/synthetic/xid-file";
  let location: string;
  const fixture = await browser(t, () => ({ status: 302, headers: { location } }));
  const client = await openClient(fixture.profile);
  try {
    for (const [resourceUrl, destination] of [
      [path, FILE_HOST + "/bbcswebdav/replaced/xid-file"],
      [path, FILE_HOST + path + "-other"],
      ["/other", FILE_HOST + "/other"],
      [path, FILE_HOST.replace("https:", "http:") + path],
      [path, FILE_HOST + ":8443" + path],
      [path, FILE_HOST.replace("https://", "https://synthetic@") + path],
      [path, FILE_HOST + ".example.test" + path],
      [path, FILE_HOST.replace("abc", "ab") + path],
      [path, FILE_HOST.replace("abc", "abcd") + path],
      [path, FILE_HOST.replace("abc", "abz") + path],
    ] as const) {
      location = destination + "?token=fixture-secret";
      const count = fixture.requests.length;
      await assert.rejects(client.download({ resourceUrl }), (error) => {
        assert.equal(
          reason(error),
          "NTULearn returned an unsupported attachment redirect. Check for an upstream file-host change.",
        );
        return true;
      });
      assert.equal(fixture.requests.length, count + 1);
      assert.equal(fixture.disposed.length, fixture.requests.length);
    }
    const count = fixture.requests.length;
    await assert.rejects(
      client.download({ resourceUrl: FILE_HOST + path }),
      /invalid campus address/,
    );
    assert.equal(fixture.requests.length, count);
    assert.deepEqual(fixture.fileContextOptions, []);
  } finally {
    await client.close();
  }
});

test("pins the WebDAV origin and disposes the isolated request context on failure", async (t) => {
  const path = "/bbcswebdav/synthetic/xid-file";
  const foreign = FILE_HOST + path;
  let answer: Reply;
  const fixture = await browser(t, ({ address }) =>
    address.origin === CAMPUS ? { status: 302, headers: { location: foreign } } : answer,
  );
  const client = await openClient(fixture.profile);
  try {
    for (const [reply, error] of [
      [{ status: 302, headers: { location: CAMPUS + path } }, /unsupported attachment redirect/],
      [
        { status: 302, headers: { location: foreign.replace("abc", "abd") } },
        /unsupported attachment redirect/,
      ],
      [{ status: 302, headers: { location: "/login" } }, /unsupported attachment redirect/],
      [{ status: 302, headers: { location: path } }, /exceeds its bound/],
      [{ status: 206 }, /did not return a full attachment/],
      [{ headers: { "content-range": "bytes 0-1/2" } }, /did not return a full attachment/],
      [{ headers: { "content-type": "text/html" } }, /web page/],
    ] satisfies [Reply, RegExp][]) {
      answer = reply;
      const requestCount = fixture.requests.length;
      const closed = fixture.state.fileContextsClosed;
      await assert.rejects(client.download({ resourceUrl: path, fileName: "file.pdf" }), error);
      assert.deepEqual(
        fixture.requests
          .slice(requestCount)
          .map(({ address, authenticated }) => [address.href, authenticated]),
        [
          [CAMPUS + path, true],
          [foreign, false],
        ],
      );
      assert.equal(fixture.disposed.length, fixture.requests.length);
      assert.equal(fixture.state.fileContextsClosed, closed + 1);
    }
  } finally {
    await client.close();
  }
});

test("closes a stalled session and reports a login action without private URLs", async (t) => {
  const fixture = await browser(t, () => assert.fail("unexpected request"), { idp: true });
  await assert.rejects(openClient(fixture.profile), {
    name: "SessionRequired",
    message: "NTULearn sign-in stalled at the identity provider. Run: npm run login",
  });
  assert.equal(fixture.state.closed, 1);
});

test("login refuses encoded paths and reports unsettled startup cleanup", async (t) => {
  const fixture = await browser(t, () => assert.fail("unexpected request"), {
    fail: true,
    failClose: true,
  });
  await assert.rejects(openLoginWindow(fixture.profile.replaceAll(" ", "%20")), /URL-encoded/);
  assert.equal(fixture.state.launched, 0);
  await assert.rejects(openLoginWindow(fixture.profile), { code: "NTULEARN_BROWSER_CLEANUP" });
  assert.equal(fixture.state.closed, 1);
});

test("passes colliding announcement paths to editions and flags missing text", async (t) => {
  const fixture = await browser(t, ({ address }) => {
    if (address.pathname === SITE) return { data: course };
    if (address.pathname.endsWith("/announcements"))
      return {
        data: {
          results: [
            { id: "first", title: "Review", body: { rawText: "First" } },
            { id: "second", title: "Review", body: { rawText: "Second" } },
            { id: "missing", title: "Review" },
          ],
        },
      };
    return { data: { results: [] } };
  });
  const client = await openClient(fixture.profile);
  try {
    const { files, unread } = await readSite(client, "site");
    assert.deepEqual(unread, ["announcements"]);
    assert.deepEqual(
      files.map(({ path }) => path),
      ["Course.md", "Announcements/undated Review.md", "Announcements/undated Review.md"],
    );
  } finally {
    await client.close();
  }
});

test("fails on missing or mismatched file detail", async (t) => {
  let detailId = "page";
  const fixture = await browser(t, ({ address }) => {
    if (address.pathname === SITE) return { data: course };
    if (address.pathname.endsWith("/children"))
      return {
        data: { results: [{ id: "page", title: "Reading", contentHandler: "resource/x-bb-file" }] },
      };
    if (address.pathname.endsWith("/contents/page"))
      return {
        data: { id: detailId, title: "Reading", contentHandler: "resource/x-bb-file" },
      };
    return { data: { results: [] } };
  });
  const client = await openClient(fixture.profile);
  try {
    await assert.rejects(readSite(client, "site"), /did not return the attachment/);
    detailId = "other";
    await assert.rejects(readSite(client, "site"), /different file item/);
  } finally {
    await client.close();
  }
});

test("only a transient launch failure retries, sign-in and failed cleanup stay red", (t) => {
  const { run, latest, requests } = demo(t);
  const opened = () => requests().filter((x) => x === "open").length;
  assert.match(run("signin", 1), /npm run login/);
  const denied = latest().status;
  assert.equal(opened(), 1);
  assert.equal(latest().status, "failed");
  run("retry");
  const retried = latest().status;
  assert.equal(opened(), 3);
  run("close-error", 1);
  assert.equal(opened(), 4);
  assert.equal(latest().status, "failed");
  assert.deepEqual(
    latest().sites.map((x) => x.status),
    ["complete", "complete", "excluded"],
  );
  checkChart("session-acquisition", "session", [
    ["unrun", "sign in required", denied],
    [denied, "transient launch retry", retried],
    [retried, "cleanup failed", latest().status],
  ]);
  assert.match(run("first", 0, ["health"]), /"session":"unchecked"/);
  assert.equal(opened(), 4);
  assert.match(run("first", 0, ["discover"]), /"courses":\[/);
  assert.match(run("first", 0, ["login"]), /"session":"unchecked"/);
  assert.equal(requests().filter((x) => x === "close").length, 5);
});

test("an unavailable viewer-only file does not suppress unrelated course material", async (t) => {
  const handler = "resource/x-bb-file";
  const page = { id: "page", title: "Withheld", contentHandler: handler, position: 0 };
  const fixture = await browser(t, ({ address }) => {
    if (address.pathname === SITE) return { data: course };
    if (address.pathname.endsWith("/children"))
      return {
        data: {
          results: [
            page,
            { id: "note", title: "Lecture", position: 1, body: { rawText: "Recent discussion" } },
          ],
        },
      };
    if (address.pathname.endsWith("/contents/page"))
      return {
        data: {
          ...page,
          contentDetail: { [handler]: { file: { viewerUrl: "/viewer", fileName: "Reading.pdf" } } },
        },
      };
    return { data: { results: [] } };
  });
  const client = await openClient(fixture.profile);
  try {
    const result = await readSite(client, "site");
    assert.equal(result.files.filter((f) => f.kind === "uncopied").length, 1);
    assert(result.files.some((f) => f.kind === "page" && f.id === "note"));
    assert(!result.files.some((f) => f.kind === "attachment"));
  } finally {
    await client.close();
  }
});

test("plain course worksheet links and scoped slide attachments survive loss of campus access", async (t) => {
  const root = "/bbcswebdav/pid-123-dt-content-rid-456_1/xid-456_1";
  const fixture = await browser(t, ({ address }) => {
    if (address.pathname === SITE) return { data: course };
    if (address.pathname.endsWith("/children"))
      return {
        data: {
          results: [
            {
              id: "_123_1",
              title: "Worksheet",
              position: 0,
              body: {
                rawText:
                  '<a href="' +
                  root +
                  '">Exercise 1</a><a href="' +
                  root +
                  '">same</a><a href="https://example.invalid' +
                  root +
                  '">offsite</a><a href="' +
                  root.replace("123", "124") +
                  '">other</a><a href="' +
                  root +
                  '?token=secret">private</a>',
              },
            },
          ],
        },
      };
    if (address.pathname.endsWith("/announcements"))
      return {
        data: {
          results: [
            {
              id: "news",
              title: "Important",
              body: {
                rawText:
                  '<a href="' +
                  ANNOUNCEMENT +
                  '/Review.pptx">Slides</a><img src="' +
                  ANNOUNCEMENT +
                  '/Figure.png"><a href="' +
                  ANNOUNCEMENT +
                  '/Bad.command">ignore</a>',
              },
            },
          ],
        },
      };
    return { data: { results: [] } };
  });
  const client = await openClient(fixture.profile);
  try {
    const { files } = await readSite(client, "site");
    const attached = files.filter((f) => f.kind === "attachment");
    assert.deepEqual(
      attached.map((x) => x.attachment.fileName),
      ["Exercise 1", "Review.pptx", "Figure.png"],
    );
    assert(!JSON.stringify(attached).includes("secret"));
  } finally {
    await client.close();
  }
});

test("only durable topic files of the current offering are accepted", () => {
  const url = "https://ntulearn.ntu.edu.sg/courses/1/AB0001/db/_12_1/embedded/Figure%201.png";
  assert.equal(topicFile("AB0001", url)?.fileName, "Figure 1.png");
  assert.equal(topicFile("AB0001", url)?.resourceUrl, url);
  assert.equal(topicFile("AB0001", url.replace("AB0001", "AB0002")), null);
  assert.equal(topicFile("AB0001", url.replace("/db/", "/students/")), null);
  assert.equal(topicFile("AB0001", url.replace("ntulearn.ntu.edu.sg", "example.test")), null);
  assert.equal(topicFile("AB0001", url + "?session=1"), null);
  assert.equal(topicFile("AB0001", url.replace("Figure", "%2F")), null);
  assert.equal(topicFile("AB0001", url.replace(".png", ".exe")), null);
});

test("topic image redirect is path bound and never carries campus headers", async (t) => {
  const path = "/courses/1/AB1234/db/_123_1/embedded/Chain%20Rule.jpg";
  let target = path;
  const fixture = await browser(t, ({ address }): Reply =>
    address.origin === CAMPUS
      ? { status: 302, headers: { location: FILE_HOST + target + "?signed=fixture" } }
      : { body: "image", headers: { "content-type": "image/jpeg" } },
  );
  const c = await openClient(fixture.profile);
  try {
    assert.deepEqual(await c.download({ resourceUrl: path }), Buffer.from("image"));
    assert.equal(fixture.requests.at(-1)?.authenticated, false);
    assert.equal(fixture.requests.at(-1)?.headers, undefined);
    target = path.replace("_123_1", "_456_1");
    await assert.rejects(c.download({ resourceUrl: path }), /unsupported attachment redirect/);
    target = "/courses/1/AB1234/private/file.png";
    await assert.rejects(c.download({ resourceUrl: target }), /unsupported attachment redirect/);
  } finally {
    await c.close();
  }
});
