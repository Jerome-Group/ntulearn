import assert from "node:assert/strict";
import { chromium } from "playwright";
import { gallery } from "../src/media/gallery.ts";
import { checkChart } from "../test/support/flow.ts";
import { courseSchema, itemSchema, type Item } from "../src/ntulearn/schema.ts";
import { courseUrl } from "../src/ntulearn/urls.ts";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const course = courseSchema.parse({ id: "one", displayName: "Synthetic course" });
  const context = await browser.newContext({ serviceWorkers: "block" });
  let hidden = false;
  let message = "Content is on its way!";
  await context.route("**/*", (route) =>
    route.request().url() === courseUrl(course.id)
      ? route.fulfill({
          contentType: "text/html",
          body: `<course-content-outline class="js-student-view-empty" ${hidden ? "hidden" : ""}>${message}</course-content-outline>`,
        })
      : route.abort(),
  );
  const inspect = (items: Item[] = []) =>
    gallery(context, {
      course,
      items,
      announcements: [],
      unavailable: { announcements: false, conversations: false },
    });
  const empty = await inspect();
  assert.deepEqual(empty, { status: "absent", total: null, cards: [], issues: [] });
  message = "Loading<span hidden>Content is on its way!</span>";
  const pending = message;
  message += `<script>setTimeout(() => document.body.innerHTML = '<div data-content-id="one">Slides</div>', 250)</script>`;
  const loaded = await inspect();
  assert.equal(loaded.status, "absent");
  message = pending;
  const spinner = await inspect();
  assert.equal(spinner.status, "partial");
  message = "Content is on its way!";
  hidden = true;
  const incomplete = await inspect();
  assert.equal(incomplete.status, "partial");
  assert.deepEqual(incomplete.issues, ["Course content did not finish loading."]);
  hidden = false;
  const conflict = await inspect([itemSchema.parse({ id: "item", title: "Slides" })]);
  assert.equal(conflict.status, "partial");
  checkChart("manual-library", "outline", [
    ["loading", "visible empty outline", empty.status],
    ["loading", "content after spinner", loaded.status],
    ["loading", "hidden message", spinner.status],
    ["loading", "hidden placeholder", incomplete.status],
    ["loading", "inventory contradicts placeholder", conflict.status],
  ]);
} finally {
  await browser.close();
}
