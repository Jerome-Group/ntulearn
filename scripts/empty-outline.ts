import assert from "node:assert/strict";
import { chromium } from "playwright";
import { gallery } from "../src/media/gallery.ts";
import { courseSchema } from "../src/ntulearn/schema.ts";
import { courseUrl } from "../src/ntulearn/urls.ts";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const course = courseSchema.parse({ id: "one", displayName: "Synthetic course" });
  const context = await browser.newContext({ serviceWorkers: "block" });
  let hidden = false;
  await context.route("**/*", (route) =>
    route.request().url() === courseUrl(course.id)
      ? route.fulfill({
          contentType: "text/html",
          body: `<course-content-outline class="js-student-view-empty" ${hidden ? "hidden" : ""}>Content is on its way!</course-content-outline>`,
        })
      : route.abort(),
  );
  const inspect = () =>
    gallery(context, {
      course,
      items: [],
      announcements: [],
      unavailable: { announcements: false, conversations: false },
    });
  assert.deepEqual(await inspect(), { status: "absent", total: null, cards: [], issues: [] });
  hidden = true;
  const incomplete = await inspect();
  assert.equal(incomplete.status, "partial");
  assert.deepEqual(incomplete.issues, ["Course content did not finish loading."]);
  console.log("Visible empty outline has no gallery. Hidden placeholder remains unresolved.");
} finally {
  await browser.close();
}
