import { demo } from "./support/demo.ts";
import { checkChart } from "./support/flow.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { chromium } from "playwright";
import type { APIRequestContext } from "playwright";
import { CourseRefused, openClient, SessionRequired } from "../src/ntulearn/client.ts";
import { openLoginWindow } from "../src/ntulearn/session.ts";
import { readSite } from "../src/sync/expected.ts";

const CAMPUS = "https://ntulearn.ntu.edu.sg";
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
type Request = { address: URL; token?: string; maxRedirects?: number };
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
  const state = { closed: 0, launched: 0 };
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
      request: {
        async get(raw: string, options: RequestOptions) {
          const address = new URL(raw);
          const record = {
            address,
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
        },
      },
      async close() {
        state.closed++;
        if (startup.failClose) throw new Error("fixture-secret");
      },
    };
  });
  return { profile, requests, disposed, state };
}

test("reads multiple membership pages without leaking or retaining responses", async (t) => {
  const fixture = await browser(t, ({ address, token, maxRedirects }) => {
    assert.equal(address.origin, CAMPUS);
    assert.equal(token, SYNTHETIC_TOKEN);
    assert.equal(maxRedirects, 0);
    if (address.pathname.endsWith("/users/me")) return { data: { id: "student" } };
    if (address.pathname === "/next") return { data: { results: [{ course: { id: "second" } }] } };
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
              position: 1,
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
        ["page", "01 Week 1/02 Handout.md"],
        ["attachment", "01 Week 1/02 handout.pdf"],
        ["attachment", "01 Week 1/02 embed.pdf"],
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

test("follows only campus file redirects, never sends a token and rejects unexpected HTML", async (t) => {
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
    await assert.rejects(client.download(attachment), /invalid campus address/);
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
