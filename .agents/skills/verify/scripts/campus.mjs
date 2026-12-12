import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { chromium } from "playwright";
import { isNtulearnUrl } from "../../../../src/ntulearn/urls.mjs";

const dir = dirname(process.env.NTULEARN_CONFIG_PATH);
const mode = process.env.NTULEARN_SCENARIO;
const course = {
  id: "_one_1",
  displayName: "Fixture",
  effectiveAvailability: { available: "Yes" },
};
const item = {
  id: "_lesson_1",
  parentId: null,
  position: mode === "moved" ? 1 : 0,
  title: "Reading",
  contentHandler: "resource/x-bb-document",
  body: { rawText: "<p>Original notes</p>" },
};

function reply(path) {
  if (path.endsWith("/users/me")) return { id: "student" };
  if (path.endsWith("/student/memberships"))
    return { results: [{ course }, {}], paging: { nextPage: "/next" } };
  if (path === "/next")
    return {
      results: [{ course: { id: "_two_1" } }],
      paging: mode === "cycle" ? { nextPage: path } : {},
    };
  if (path.endsWith("/courses/_one_1")) return course;
  if (path.endsWith("/contents/ROOT/children")) return { results: [item] };
  assert.match(path, /\/(announcements|conversations)$/);
  return { results: [] };
}

chromium.launchPersistentContext = async (profile, { headless }) => {
  assert.equal(profile, join(dir, "profile"));
  assert.equal(headless, process.argv[2] !== "login");
  let capture;
  const events = ["Opening"];
  const page = {
    on: (name, fn) => {
      assert.equal(name, "request");
      capture = fn;
    },
    goto: async (url) => {
      assert(isNtulearnUrl(url));
      capture?.({ headers: () => ({ "x-blackboard-xsrf": "fixture-token" }) });
    },
    url: () => "https://example.invalid/fixture",
    waitForURL: async () => events.push("Ready"),
  };
  return {
    pages: () => [page],
    request: {
      get: async (address, { headers }) => {
        assert(isNtulearnUrl(address));
        assert.equal(headers["X-Blackboard-XSRF"], "fixture-token");
        const path = new URL(address).pathname;
        events.push(path);
        return {
          status: () => (mode === "unread" && path.endsWith("/announcements") ? 403 : 200),
          json: async () => reply(path),
        };
      },
    },
    close: async () => {
      events.push("Closed");
      await appendFile(join(dir, "sessions"), JSON.stringify(events) + "\n");
    },
  };
};
