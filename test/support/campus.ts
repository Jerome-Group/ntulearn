import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { mock } from "node:test";
import { chromium } from "playwright";

const config = process.env.NTULEARN_CONFIG_PATH;
const step = process.env.NTULEARN_SCENARIO;
assert(config && step);
const root = dirname(config);
if (step === "stop-before" || step === "stop-published" || step === "stop-lesson") {
  const link = fs.link;
  mock.method(fs, "link", async (...args: Parameters<typeof link>) => {
    const pdf = String(args[1]).endsWith(".pdf");
    if (pdf && step === "stop-before") process.exit(42);
    await link(...args);
    if (step === "stop-lesson" ? String(args[1]).endsWith("/Lesson.md") : pdf) process.exit(42);
  });
  syncBuiltinESMExports();
}
if (step === "torn-site" || step === "torn-schedule") {
  const open = fs.open;
  let changed = false;
  mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
    const handle = await open(...args);
    const path = String(args[0]);
    if (!changed && path.endsWith("/Source manifest.json")) {
      changed = true;
      const target =
        step === "torn-site"
          ? join(dirname(path), "Sync status.json")
          : join(root, "runtime/latest.json");
      appendFileSync(target, " ");
    }
    return handle;
  });
  syncBuiltinESMExports();
}
const limitedAttachment = step === "attached-large" || step === "attached-deep";
const attached = step === "attached" || limitedAttachment;
const attachedPlayer =
  "https://api.sg.kaltura.com/p/123/sp/456/embedIframeJs/uiconf_id/123/partner_id/123?iframeembed=true&entry_id=0_example1";
const attachmentBody = [
  '<iframe src="' + attachedPlayer.replaceAll("&", "&amp;") + '"></iframe>',
  '<iframe src="https://www.youtube-nocookie.com/embed/exampleYT01"></iframe>',
  '<iframe src="https://www.youtube.com/embed/exampleYT02"></iframe>',
  '<script>"' + attachedPlayer.replace("0_example1", "0_ignored1") + '"</script>',
  '<iframe src="' + attachedPlayer.replace("/p/123/", "/admin/123/") + '"></iframe>',
].join("\n");
const tutorial = step === "tutorial" || step === "correction";
const changes = step !== "first" && step !== "tutorial";
const movie = step === "edition" || step === "revised-movie";
const title = movie ? "Lecture 2026-01-05" : tutorial ? "Tutorial 07 Questions" : "Slides";
const trace = (event: string) => appendFileSync(join(root, "requests.txt"), event + "\n");
if (process.env.NTULEARN_CLOCK)
  mock.timers.enable({
    apis: step === "timeout" ? ["Date", "setTimeout"] : ["Date"],
    now: Date.parse(process.env.NTULEARN_CLOCK),
  });

function reply(path: string) {
  if (path.endsWith("/users/me")) return { id: "synthetic" };
  if (path.endsWith("/memberships"))
    return {
      results: [
        { course: { id: "one", effectiveAvailability: step !== "locked" } },
        { course: { id: "two" } },
        ...(step === "mixed"
          ? ["shut", "empty", "denied", "offline"].map((id) => ({
              course: { id, effectiveAvailability: id !== "shut" },
            }))
          : []),
      ],
    };
  const site = path.split("/")[5];
  if (site === "empty")
    return path.endsWith("/empty") ? { id: site, displayName: "Empty" } : { results: [] };
  assert(site === "one" || site === "two" || site === "parked");
  const updated = changes && site === "one" && step !== "edition";
  if (path.endsWith("/" + site))
    return { id: site, displayId: site, displayName: "Example " + site };
  if (step === "empty-course" || step === "empty-unread") return { results: [] };
  if (path.endsWith("/contents/ROOT/children"))
    return {
      results: [
        {
          id: "folder",
          position: 0,
          title: tutorial ? "Teaching Week 8" : "Week 1",
          contentHandler: "resource/x-bb-folder",
        },
      ],
    };
  if (step === "empty-folders") return { results: [] };
  if (attached && path.endsWith("/contents/folder/children"))
    return {
      results: [...(limitedAttachment ? ["Packed.html"] : []), "Overview.html", "Overview"].map(
        (fileName) => ({
          id: fileName,
          title: fileName,
          position: 0,
          contentHandler: "resource/x-bb-file",
          modifiedDate: "2026-01-01T00:00:00Z",
          contentDetail: {
            "resource/x-bb-file": {
              file: {
                fileName,
                fileId: fileName,
                permanentUrl: "/bbcswebdav/" + site + "/" + fileName,
              },
            },
          },
        }),
      ),
    };
  if (path.endsWith("/contents/folder/children"))
    return {
      results: [
        {
          id: "slides",
          title,
          position: 0,
          contentHandler: "resource/x-bb-file",
          modifiedDate: updated ? "2026-01-02T00:00:00Z" : "2026-01-01T00:00:00Z",
          contentDetail: {
            "resource/x-bb-file": {
              file: {
                fileName: title + (step === "video" || movie ? ".mp4" : ".pdf"),
                fileId: "slides-file",
                permanentUrl: "/bbcswebdav/" + site + "/slides",
              },
            },
          },
        },
      ],
    };
  if (path.endsWith("/announcements"))
    return {
      results: [
        {
          id: "notice",
          title: "Workshop",
          createdDate: "2026-01-01T00:00:00.000Z",
          body: { displayText: "<p>Meet in room " + (updated ? "B" : "A") + ".</p>" },
        },
      ],
    };
  assert(path.endsWith("/conversations"));
  return { results: [] };
}

function pdf(text: string) {
  const stream = "BT /F1 12 Tf 12 44 Td (" + text + ") Tj ET\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 220 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "endstream",
  ];
  let file = "%PDF-1.4\n",
    table = "xref\n0 6\n0000000000 65535 f \n";
  for (const [index, object] of objects.entries()) {
    table += String(file.length).padStart(10, "0") + " 00000 n \n";
    file += index + 1 + " 0 obj\n" + object + "\nendobj\n";
  }
  return Buffer.from(
    file + table + "trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n" + file.length + "\n%%EOF\n",
  );
}

let opened = 0;
let release: (() => void) | undefined;
mock.method(chromium, "launchPersistentContext", async (profile: string) => {
  assert.equal(profile, join(root, "profile"));
  trace("open");
  if (step === "retry" && !opened++) throw new Error("Transient launch failure");
  let capture:
    ((request: { url(): string; headers(): Record<string, string> }) => void) | undefined;
  const page = {
    on: (_name: string, fn: typeof capture) => {
      capture = fn;
    },
    goto: async (url: string) =>
      capture?.({ url: () => url, headers: () => ({ "x-blackboard-xsrf": "synthetic" }) }),
    waitForURL: async () => {
      if (step === "signin") throw new Error("Sign-in required");
    },
    url: () => "https://example.invalid/",
  };
  return {
    pages: () => [page],
    newPage: async () => {
      let url = "";
      const locator = {
        first: () => locator,
        filter: () => locator,
        or: () => locator,
        isVisible: async () => false,
        waitFor: async () => {},
        count: async () => 1,
        evaluateAll: async () => [],
      };
      const frame = {
        url: () => url,
        page: () => tab,
        getByRole: () => locator,
        locator: (selector: string) =>
          selector === "video"
            ? {
                ...locator,
                evaluateAll: async () => [
                  { time: 2, duration: 8, width: 960, height: 540, captions: false },
                ],
              }
            : locator,
      };
      const tab = {
        goto: async (address: string) => {
          url = address;
          const target = new URL(url);
          trace(target.hostname === "api.sg.kaltura.com" ? url : target.pathname);
        },
        url: () => url,
        locator: () => locator,
        frames: () => (attached && url === attachedPlayer ? [frame] : []),
        waitForTimeout: async () => {},
        close: async () => {},
      };
      return tab;
    },
    request: {
      get: async (url: string) => {
        const path = new URL(url).pathname;
        trace(path);
        if (step === "interrupted" && path.endsWith("/courses/one")) process.exit(42);
        if (
          (step === "interrupt-second" || step === "interrupt-unread") &&
          path.endsWith("/courses/two")
        )
          process.exit(42);
        if (step === "timeout" && path.endsWith("/courses/one"))
          return new Promise((_, reject) => {
            release = () => reject(new Error("closed by deadline"));
            mock.timers.tick(20 * 60_000);
          });
        const site = path.includes("/one/") ? "one" : path.includes("/parked/") ? "parked" : "two";
        const denied =
          path.endsWith("/courses/denied") ||
          step === "all-refused" ||
          (step === "refused" && path.endsWith("/courses/two")) ||
          ((step === "unread" || step === "interrupt-unread" || step === "empty-unread") &&
            path.endsWith("/announcements"));
        if (movie && path.startsWith("/bbcswebdav/"))
          return {
            status: () => 200,
            url: () => url,
            headers: () => ({ "content-type": "video/mp4" }),
            dispose: async () => {},
            body: async () => Buffer.from("movie " + step),
          };
        if (attached && path.startsWith("/bbcswebdav/"))
          return {
            status: () => 200,
            url: () => url,
            headers: () => ({
              "content-type": path.endsWith(".html") ? "text/html" : "application/octet-stream",
            }),
            dispose: async () => {},
            body: async () => {
              if (path.endsWith("/Packed.html"))
                return Buffer.from(
                  step === "attached-large"
                    ? "<p>" + " ".repeat(16 * 1024 * 1024 - 6) + "</p>"
                    : "<div>".repeat(5000) + "<p>Nested content</p>" + "</div>".repeat(5000),
                );
              if (path.endsWith(".html")) return Buffer.from(attachmentBody);
              return Buffer.from(
                "000000206674797069736f6d0000020069736f6d69736f32617663316d703431",
                "hex",
              );
            },
          };
        return {
          status: () => (denied ? 403 : path.endsWith("/courses/offline") ? 503 : 200),
          ok: () => !denied && !path.endsWith("/courses/offline"),
          url: () => url,
          headers: () => ({ "content-type": "application/pdf" }),
          dispose: async () => {},
          json: async () => reply(path),
          body: async () =>
            pdf(
              tutorial
                ? "Tutorial 7 - Week 8 - Solve x + 1 = " + (site === "one" && changes ? "4" : "3")
                : site + " version " + (site === "one" && changes ? "2" : "1"),
            ),
        };
      },
    },
    close: async () => {
      trace("close");
      release?.();
      if (step === "close-error") throw new Error("Unsettled");
    },
  };
});
