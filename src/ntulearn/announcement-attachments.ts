import TurndownService from "turndown";
import type { Announcement, Attachment, Course, Item } from "./schema.ts";
import { isCampusUrl, parseUrl } from "./urls.ts";

function campusLinks(source: string, accept: (node: HTMLElement, url: URL) => void) {
  if (!source.includes("/bbcswebdav/")) return;
  const collect = (node: HTMLElement) => {
    if (node.nodeName !== "A" && node.nodeName !== "IMG") return;
    const href = node.getAttribute(node.nodeName === "A" ? "href" : "src");
    const url = href ? parseUrl(href) : null;
    if (!isCampusUrl(url) || /[?#]/.test(url.href) || !url.pathname.startsWith("/bbcswebdav/"))
      return;
    accept(node, url);
  };
  const parser = new TurndownService({
    blankReplacement: (_text, node) => {
      collect(node);
      return "";
    },
  });
  parser.addRule("courseFiles", {
    filter: ["a", "img"],
    replacement: (text, node) => {
      collect(node);
      return text;
    },
  });
  parser.turndown(source);
}

export function worksheetLinks(item: Item, files: Map<string, Attachment>) {
  const html = [item.body?.displayText, item.body?.rawText, item.description].join("\n");
  campusLinks(html, (node, url) => {
    const ref = url.pathname.match(/^\/bbcswebdav\/pid-(\d+)-dt-content-rid-(\d+_\d+)\/xid-\2$/i);
    if (
      !ref ||
      item.id !== "_" + ref[1] + "_1" ||
      files.has(url.href) ||
      node.hasAttribute("data-bbfile")
    )
      return;
    const name = (
      node.getAttribute("download") ||
      node.textContent ||
      node.getAttribute("alt") ||
      ""
    ).trim();
    const fileName = (name && !/^https?:/i.test(name) ? name : "File " + ref[2]).slice(0, 180);
    files.set(url.href, { resourceUrl: url.href, fileName });
  });
}

export function announcementAttachments(course: Course, announcement: Announcement): Attachment[] {
  const courseId = course.displayId || course.courseId;
  if (!courseId) return [];
  const files = new Map<string, Attachment>();
  const html = [announcement.body?.displayText, announcement.body?.rawText].join("\n");
  campusLinks(html, (_node, url) => {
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
      !/\.(?:pdf|docx?|rtf|xlsx?|pptx?|csv|txt|png|jpe?g|gif|webp|zip|mp4|mov|vtt|srt)$/i.test(
        fileName,
      ) ||
      /[/\\\u0000-\u001f\u007f]/.test(fileName)
    )
      return;
    files.set(url.href, { resourceUrl: url.href, fileName });
  });
  return [...files.values()];
}
