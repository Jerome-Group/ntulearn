import type { BrowserContext } from "playwright";
import { Problem } from "../config.ts";
import { htmlToMarkdown } from "../sync/markdown.ts";
import type { Attachment, Course, Item } from "./schema.ts";
import { SessionRequired } from "./session.ts";
import { courseUrl, isCampusUrl, isSignInUrl, parseUrl } from "./urls.ts";

export function topicFile(term: string, source: string): Attachment | null {
  const url = parseUrl(source);
  if (!isCampusUrl(url) || url.search || url.hash) return null;
  let parts;
  try {
    parts = url.pathname.split("/").map(decodeURIComponent);
  } catch {
    return null;
  }
  const fileName = parts[7];
  if (
    parts.length !== 8 ||
    parts[1] !== "courses" ||
    parts[2] !== "1" ||
    parts[3] !== term ||
    parts[4] !== "db" ||
    !/^_\d+_\d+$/.test(parts[5]!) ||
    parts[6] !== "embedded" ||
    !fileName ||
    !/\.(?:jpe?g|png|gif|webp|pdf|docx?|pptx?|xlsx?|csv|txt)$/i.test(fileName) ||
    /[/\\\0-\x1f]/.test(fileName)
  )
    return null;
  return { fileName, resourceUrl: url.href };
}

export type Topic = {
  body: string;
  files: { image: boolean; attachment: Attachment }[];
  url: string;
  incomplete: boolean;
};

export async function instructorTopic(
  context: BrowserContext,
  course: Course,
  target: Item,
): Promise<Topic> {
  const term = course.displayId || course.courseId;
  if (
    !term ||
    target.contentHandler !== "resource/x-bb-forumlink" ||
    target.contentDetail?.[target.contentHandler]?.isDiscussionCreatedByStudent !== false ||
    !/^_\d+_\d+$/.test(target.id)
  )
    throw new Problem("Instructor topic unavailable.");
  const url = courseUrl(course.id).replace(/\/outline$/, "/discussion/" + target.id);
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    if (isSignInUrl(parseUrl(page.url()))) throw new SessionRequired();
    const body = page.locator(
      ".discussion-topic-body .discussion-description .ql-disabled .ql-editor",
    );
    await body.waitFor({ state: "visible", timeout: 15000 });
    const actual = parseUrl(page.url());
    if (
      !isCampusUrl(actual) ||
      actual.pathname !== new URL(url).pathname ||
      [...actual.searchParams.keys()].some((k) => k !== "view") ||
      (await body.count()) !== 1
    )
      throw new Problem("Review the discussion topic identity.");
    const content = await body.evaluate((node) => {
      const files = Array.from(node.querySelectorAll("img[src],a[href]"), (n) => {
        if (n instanceof HTMLImageElement) return { image: true, source: n.src };
        if (n instanceof HTMLAnchorElement) return { image: false, source: n.href };
        throw new Error("Unknown topic attachment.");
      });
      const copy = node.cloneNode(true);
      if (!(copy instanceof HTMLElement)) throw new Error("Missing discussion body.");
      copy
        .querySelectorAll("button,script,style,form,img,iframe,svg,input,[hidden]")
        .forEach((n) => n.remove());
      copy.querySelectorAll("a").forEach((a) => a.replaceWith(a.textContent ?? ""));
      return { html: copy.innerHTML, files };
    });
    const files = new Map<string, Topic["files"][number]>();
    let incomplete = false;
    for (const { image, source } of content.files) {
      const file = topicFile(term, source);
      if (!file) {
        if (image) incomplete = true;
        continue;
      }
      files.set(file.resourceUrl, { image, attachment: file });
    }
    const text = htmlToMarkdown(content.html);
    if (!text && !files.size) throw new Problem("Instructor topic returned no body.");
    return { url, body: text, files: [...files.values()], incomplete };
  } finally {
    await page.close();
  }
}
