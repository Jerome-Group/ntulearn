import TurndownService from "turndown";
import { isSupplied, readEmbed } from "../ntulearn/content.ts";
import type { Presentation } from "../ntulearn/content.ts";
import type { Announcement, Course, Item } from "../ntulearn/schema.ts";
import { courseUrl } from "../ntulearn/urls.ts";

const EMBED_ATTRIBUTE = "data-bbfile";

const CARRIED_OBJECTS = new Set(["IFRAME", "OBJECT", "EMBED"]);

const EVENT_HANDLER_ATTRIBUTE = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
// Turndown can emit spaces for a line break.
const BLANK_LINE_RUN = /\n(?:[ \t]*\n){2,}/g;

const turndown = new TurndownService({
  bulletListMarker: "-",
  codeBlockStyle: "fenced",
  headingStyle: "atx",

  blankReplacement: (_content, node) =>
    carriedObjectNote(node) ?? ("isBlock" in node && node.isBlock ? "\n\n" : ""),
});

const destinationDecoder = new TurndownService();
destinationDecoder.addRule("destination", {
  filter: "a",
  replacement: (_text, node) => node.getAttribute("href") ?? "",
});

turndown.remove(["script", "style", "form"]);
turndown.addRule("index", {
  filter: ["sup", "sub"],
  replacement: (text, node) => {
    const tag = node.nodeName.toLowerCase();
    return "<" + tag + ">" + text + "</" + tag + ">";
  },
});

turndown.addRule("unsafeDestination", {
  filter: (node) =>
    (node.nodeName === "A" && executableAddress(node.getAttribute("href"))) ||
    (node.nodeName === "IMG" && executableAddress(node.getAttribute("src"))),
  replacement: (text, node) =>
    node.nodeName === "A" ? `[${text}](#)` : (node.getAttribute("alt") ?? ""),
});

turndown.addRule("carriedObject", {
  filter: (node) => CARRIED_OBJECTS.has(node.nodeName),
  replacement: (_text, node) => carriedObjectNote(node) ?? "",
});

// Some anchors lack a label or href. Their data-bbfile still identifies the player or file.
turndown.addRule("bbEmbed", {
  filter: (node) => node.nodeName === "A" && node.hasAttribute(EMBED_ATTRIBUTE),
  replacement: (text, node) => {
    const embed = readEmbed(node.getAttribute(EMBED_ATTRIBUTE));
    const target = safeAddress(firstSupplied(node.getAttribute("href"), embed?.url));
    const label = firstSupplied(
      text,
      embed?.linkName,
      embed?.displayName,
      embed?.fileName,
      embed?.title,
    );
    if (!target) return label ?? "";
    return `[${label ?? target}](${target})`;
  },
});

export function htmlToMarkdown(value: string | null | undefined): string {
  const html = String(value ?? "").replace(EVENT_HANDLER_ATTRIBUTE, "");
  return turndown.turndown(html).replace(BLANK_LINE_RUN, "\n\n").trim();
}

export function courseDocument(course: Course): string {
  const description = htmlToMarkdown(course.description);
  return document(course.displayName, [
    [
      `- Course ID: ${course.displayId || course.courseId || course.id}`,
      `- Source: ${courseUrl(course.id)}`,
    ].join("\n"),
    description,
  ]);
}

export function contentDocument(item: Item, presentation: Presentation | null = null): string {
  const description = htmlToMarkdown(item.description);
  const body = htmlToMarkdown(item.body?.displayText || item.body?.rawText);
  const sections = [
    description && `## Description\n\n${description}`,
    body && `## Content\n\n${body}`,
    presentationSection(presentation),
  ];
  return sections.some(Boolean) ? document(item.title, sections) : "";
}

function presentationSection(presentation: Presentation | null): string {
  if (!presentation) return "";
  switch (presentation.kind) {
    case "external-link":
      return `## External link\n\n${presentation.url}`;
    case "assessment-card":
      return (
        "## Assessment\n\n" +
        (presentation.dueDate ? "- Due: " + presentation.dueDate + "\n\n" : "") +
        "This assessment is online only. Questions, attempts, answers, grades, and submissions are not copied.\n\n" +
        `[Open course in NTULearn](${presentation.courseUrl})`
      );
    case "course-link":
      return (
        "## Course link\n\n" +
        "The linked content remains online in NTULearn. Open the course to find it.\n\n" +
        `[Open course in NTULearn](${presentation.courseUrl})\n\n` +
        `<!-- ntulearn: course-link target=${encodeURIComponent(presentation.targetContentId)} -->`
      );
  }
}

export function announcementDocument(announcement: Announcement): string {
  const body = htmlToMarkdown(announcement.body?.displayText || announcement.body?.rawText);
  return document(announcement.title, [
    [
      `- Created: ${isoDate(announcement.createdDate) ?? "Unknown"}`,
      `- Modified: ${isoDate(announcement.modifiedDate) ?? "Unknown"}`,
    ].join("\n"),
    body,
  ]);
}

export function isoDate(value: string | number | null | undefined): string | null {
  if (!value) return null;
  return typeof value === "number" ? new Date(value).toISOString() : value;
}

function document(title: string, sections: string[]): string {
  return `# ${title}\n\n${sections.filter(Boolean).join("\n\n")}\n`;
}

function carriedObjectNote(node: HTMLElement): string | null {
  if (!CARRIED_OBJECTS.has(node.nodeName)) return null;
  const address = safeAddress(firstSupplied(node.getAttribute("src"), node.getAttribute("data")));
  const name = node.nodeName.toLowerCase();
  return notCopiedNote(
    address ? `an embedded \`${name}\` at ${address}` : `an embedded \`${name}\` with no address`,
  );
}

const NOT_COPIED_SUFFIX = ". Open this item in NTULearn to see it.";

export function withoutEmbedNoteSuffix(markdown: string): string {
  return markdown.replace(
    /^> \*\*Not copied\*\* — an embedded `(?:iframe|object|embed)` at .+$/gm,
    (note) => (note.endsWith(NOT_COPIED_SUFFIX) ? note.slice(0, -NOT_COPIED_SUFFIX.length) : note),
  );
}

function notCopiedNote(subject: string): string {
  return `\n\n> **Not copied** — ${subject}${NOT_COPIED_SUFFIX}\n\n`;
}

function firstSupplied(...values: unknown[]): string | null {
  for (const value of values) {
    const text = typeof value === "string" ? value.trim() : "";
    if (isSupplied(text)) return text;
  }
  return null;
}

function safeAddress(value: string | null): string | null {
  return executableAddress(value) ? "#" : value;
}

function executableAddress(value: string | null): boolean {
  if (typeof value !== "string") return false;
  // CommonMark decodes entities and punctuation escapes again after HTML parsing.
  const escaped = value.replace(/\\([!-/:-@[-`{-~])/g, "$1");
  const rendered = destinationDecoder.turndown(
    `<a href="${escaped.replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}">destination</a>`,
  );
  return /^javascript:/i.test(rendered.replace(/[\u0000-\u0020\u007f]/g, ""));
}
