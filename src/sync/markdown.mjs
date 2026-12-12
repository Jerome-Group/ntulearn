import TurndownService from "turndown";
import { isSupplied, kindOf } from "../ntulearn/content.mjs";
import { courseUrl } from "../ntulearn/urls.mjs";

const EMBED_ATTRIBUTE = "data-bbfile";

const CARRIED_OBJECTS = new Set(["IFRAME", "OBJECT", "EMBED"]);

const EVENT_HANDLER_ATTRIBUTE = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
// Turndown can emit spaces for a line break.
const BLANK_LINE_RUN = /\n(?:[ \t]*\n){2,}/g;

const turndown = new TurndownService({
  bulletListMarker: "-",
  codeBlockStyle: "fenced",
  headingStyle: "atx",

  // Turndown handles empty frames and objects before applying custom rules.
  blankReplacement: (content, node) => carriedObjectNote(node) ?? (node.isBlock ? "\n\n" : ""),
});

const destinationDecoder = new TurndownService();
destinationDecoder.addRule("destination", {
  filter: "a",
  replacement: (_text, node) => node.getAttribute("href"),
});

turndown.remove(["script", "style", "form"]);

turndown.addRule("unsafeDestination", {
  filter: (node) =>
    (node.nodeName === "A" && executableAddress(node.getAttribute("href"))) ||
    (node.nodeName === "IMG" && executableAddress(node.getAttribute("src"))),
  replacement: (text, node) =>
    node.nodeName === "A" ? `[${text}](#)` : (node.getAttribute("alt") ?? ""),
});

turndown.addRule("carriedObject", {
  filter: (node) => CARRIED_OBJECTS.has(node.nodeName),
  replacement: (text, node) => carriedObjectNote(node),
});

// Some anchors lack a label or href. Their data-bbfile still identifies the player or file.
turndown.addRule("bbEmbed", {
  filter: (node) => node.nodeName === "A" && node.hasAttribute(EMBED_ATTRIBUTE),
  replacement: (text, node) => {
    const embed = embedOf(node);
    const target = safeAddress(firstSupplied(node.getAttribute("href"), embed.url));
    const label = firstSupplied(
      text,
      embed.linkName,
      embed.displayName,
      embed.fileName,
      embed.title,
    );
    if (!target) return label ?? "";
    return `[${label ?? target}](${target})`;
  },
});

export function htmlToMarkdown(value) {
  const html = String(value ?? "").replace(EVENT_HANDLER_ATTRIBUTE, "");
  return turndown.turndown(html).replace(BLANK_LINE_RUN, "\n\n").trim();
}

export function courseDocument(course) {
  const description = htmlToMarkdown(course.description);
  return document(course.displayName, [
    [
      `- Course ID: ${course.displayId || course.courseId || course.id}`,
      `- Source: ${courseUrl(course.id)}`,
    ].join("\n"),
    description,
  ]);
}

export function syncStamp(when) {
  return document("Last synced", [
    `- Synced: ${when}`,
    "This file records when the sync last ran, and is rewritten on every completed walk. Course " +
      "documents and attachments are written only when the course moved.",
  ]);
}

export function contentDocument(item, presentation = null) {
  const description = htmlToMarkdown(item.description);
  const body = htmlToMarkdown(item.body?.displayText || item.body?.rawText);
  const sections = [
    description && `## Description\n\n${description}`,
    body && `## Content\n\n${body}`,
    presentationSection(presentation),
  ];
  return sections.some(Boolean) ? document(item.title, sections) : "";
}

function presentationSection(presentation) {
  if (!presentation) return "";
  switch (presentation.kind) {
    case "external-link":
      return `## External link\n\n${presentation.url}`;
    case "assessment-card":
      return (
        `## Assessment\n\n- Due: ${presentation.dueDate}\n\n` +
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

const UNCOPIED_MARK = "<!-- ntulearn: nothing to copy -->";

const UNCOPIED_STATEMENT =
  "This item carries no text, no link and no attachment, so there was nothing to copy. " +
  "Open it in NTULearn.";

export function uncopiedDocument(item, trail) {
  return document(item.title, [
    [`- Kind: ${kindOf(item)}`, trail && `- Trail: ${trail}`].filter(Boolean).join("\n"),
    UNCOPIED_STATEMENT,
    UNCOPIED_MARK,
  ]);
}

export function isUncopiedDocument(text) {
  if (typeof text !== "string") return false;
  return text.includes(UNCOPIED_MARK) || text.includes(UNCOPIED_STATEMENT);
}

export function announcementDocument(announcement) {
  const body = htmlToMarkdown(announcement.body?.displayText || announcement.body?.rawText);
  return document(announcement.title, [
    [
      `- Created: ${isoDate(announcement.createdDate) ?? "Unknown"}`,
      `- Modified: ${isoDate(announcement.modifiedDate) ?? "Unknown"}`,
    ].join("\n"),
    body,
  ]);
}

export function isoDate(value) {
  if (!value) return null;
  return typeof value === "number" ? new Date(value).toISOString() : value;
}

function document(title, sections) {
  return `# ${title}\n\n${sections.filter(Boolean).join("\n\n")}\n`;
}

function carriedObjectNote(node) {
  if (!CARRIED_OBJECTS.has(node.nodeName)) return null;
  const address = safeAddress(firstSupplied(node.getAttribute("src"), node.getAttribute("data")));
  const name = node.nodeName.toLowerCase();
  return notCopiedNote(
    address ? `an embedded \`${name}\` at ${address}` : `an embedded \`${name}\` with no address`,
  );
}

function notCopiedNote(subject) {
  return `\n\n> **Not copied** — ${subject}. Open this item in NTULearn to see it.\n\n`;
}

function embedOf(node) {
  try {
    return JSON.parse(node.getAttribute(EMBED_ATTRIBUTE)) ?? {};
  } catch {
    return {};
  }
}

function firstSupplied(...values) {
  for (const value of values) {
    const text = typeof value === "string" ? value.trim() : "";
    if (isSupplied(text)) return text;
  }
  return null;
}

function safeAddress(value) {
  return executableAddress(value) ? "#" : value;
}

function executableAddress(value) {
  if (typeof value !== "string") return false;
  // CommonMark decodes entities and punctuation escapes again after HTML parsing.
  const escaped = value.replace(/\\([!-/:-@[-`{-~])/g, "$1");
  const rendered = destinationDecoder.turndown(
    `<a href="${escaped.replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}">destination</a>`,
  );
  // eslint-disable-next-line no-control-regex -- intentional URL scheme normalization
  return /^javascript:/i.test(rendered.replace(/[\u0000-\u0020\u007f]/g, ""));
}
