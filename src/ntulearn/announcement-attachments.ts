import TurndownService from "turndown";
import type { Announcement, Attachment, Course } from "./schema.ts";
import { isCampusUrl, parseUrl } from "./urls.ts";

export function announcementAttachments(course: Course, announcement: Announcement): Attachment[] {
  const courseId = course.displayId || course.courseId;
  if (!courseId) return [];
  const files = new Map<string, Attachment>();
  const collect = (node: HTMLElement) => {
    const href = node.nodeName === "A" && node.getAttribute("href");
    const url = href ? parseUrl(href) : null;
    if (!isCampusUrl(url) || /[?#]/.test(url.href)) return;
    let parts: string[];
    try {
      parts = url.pathname.split("/").slice(1).map(decodeURIComponent);
    } catch {
      return;
    }
    const fileName = parts[6];
    if (
      parts.length !== 7 ||
      parts.slice(0, 3).join("/") !== "bbcswebdav/internal/courses" ||
      parts[3] !== courseId ||
      parts[4] !== "announcements" ||
      parts[5] !== announcement.id ||
      !fileName ||
      !/\.pdf$/i.test(fileName) ||
      /[/\\\u0000-\u001f\u007f]/.test(fileName)
    ) {
      return;
    }
    files.set(url.href, { resourceUrl: url.href, fileName });
  };
  const parser = new TurndownService({
    blankReplacement: (_text, node) => {
      collect(node);
      return "";
    },
  });
  parser.addRule("announcementLinks", {
    filter: "a",
    replacement: (text, node) => {
      collect(node);
      return text;
    },
  });
  parser.turndown(`${announcement.body?.displayText ?? ""}\n${announcement.body?.rawText ?? ""}`);
  return [...files.values()];
}
