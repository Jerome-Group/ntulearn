import { absoluteUrl, courseUrl, isNtulearnUrl } from "./urls.mjs";

const FOLDER_HANDLER = "resource/x-bb-folder";
const FILE_HANDLER = "resource/x-bb-file";
const ASSESSMENT_HANDLER = "resource/x-bb-asmt-test-link";
const COURSE_LINK_HANDLER = "resource/x-bb-courselink";
const KIND_NAMES = {
  "resource/x-bb-asmt-test-link": "Test",
  "resource/x-bb-assignment": "Assignment",
  "resource/x-plugin-scormengine": "SCORM package",
};
const EMBED = /<(?:a|img)\b[^>]*\bdata-bbfile="([^"]+)"[^>]*>/g;
const ELEMENT_LINK = /\b(?:href|src)="([^"]+)"/;
const CONTENT_DETAIL_PATH = /^\/learn\/api\/v1\/courses\/([^/]+)\/contents\/([^/]+)$/;

// Learning Modules also set isFolder, under their own handler key.
export function isFolder(item) {
  if (item.contentHandler === FOLDER_HANDLER) return true;
  return Object.values(item.contentDetail ?? {}).some((detail) => detail?.isFolder === true);
}

export function isFile(item) {
  return item.contentHandler === FILE_HANDLER;
}

// Plugins add handler keys. See docs/research/does-blackboard-document-the-content-handlers.md.
export function kindOf(item) {
  return KIND_NAMES[item.contentHandler] ?? item.contentHandler ?? "Unknown";
}

export function attachmentsOf(item) {
  const files = [];
  const attached = item.contentDetail?.[FILE_HANDLER]?.file;
  if (attached?.permanentUrl) files.push({ ...attached, resourceUrl: attached.permanentUrl });

  const html = `${item.body?.rawText ?? ""}\n${item.body?.displayText ?? ""}`;
  for (const [element, encoded] of html.matchAll(EMBED)) {
    try {
      const embedded = JSON.parse(decodeHtmlEntities(encoded));
      const resourceUrl = embeddedUrl(embedded, element);
      if (resourceUrl) files.push({ ...embedded, resourceUrl });
    } catch {
      continue;
    }
  }

  return [...new Map(files.map((file) => [attachmentUrlKey(file.resourceUrl), file])).values()];
}

function attachmentUrlKey(resourceUrl) {
  try {
    return absoluteUrl(resourceUrl);
  } catch {
    return resourceUrl;
  }
}

export function attachmentName(item, attachment) {
  return (
    attachment.fileName || attachment.linkName || attachment.displayName || `${item.title}.bin`
  );
}

export function itemPresentationOf(item, { courseId } = {}) {
  if (isFolder(item)) return null;
  const detail = item.contentDetail?.[item.contentHandler];
  if (isSupplied(courseId)) {
    if (
      item.contentHandler === ASSESSMENT_HANDLER &&
      detail?.test &&
      typeof detail.test === "object" &&
      !Array.isArray(detail.test)
    ) {
      const dueDate = personalDueDateOf(item);
      if (dueDate) {
        return {
          kind: "assessment-card",
          dueDate,
          courseUrl: courseUrl(encodeURIComponent(courseId)),
        };
      }
    }
    if (item.contentHandler === COURSE_LINK_HANDLER) {
      const targetContentId = courseLinkTargetOf(item, detail, courseId);
      if (targetContentId) {
        return {
          kind: "course-link",
          targetContentId,
          courseUrl: courseUrl(encodeURIComponent(courseId)),
        };
      }
    }
  }

  const url = externalLinkOf(item);
  return url ? { kind: "external-link", url } : null;
}

// The SCORM links lost in #53 used launchUrl. LTI placements use launchLink.
function externalLinkOf(item) {
  const detail = Object.values(item.contentDetail ?? {})[0] ?? {};
  const link = detail.url || detail.launchUrl || detail.launchLink || detail.placement?.launchLink;
  return link ? absoluteUrl(link) : null;
}

function personalDueDateOf(item) {
  const value = item.genericReadOnlyData?.dueDate;
  if (typeof value !== "string") return null;
  const parts = value.match(
    /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/,
  );
  if (!parts) return null;
  const [year, month, day] = parts.slice(1).map(Number);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1] ? new Date(value).toISOString() : null;
}

function courseLinkTargetOf(item, detail, courseId) {
  if (
    detail?.linkSourceTable !== "CONTENT" ||
    detail.courseContent !== item.id ||
    !isSupplied(detail.linkSourceId) ||
    detail.linkSourceId === item.id ||
    !isSupplied(item.contentDetailUrl)
  ) {
    return null;
  }
  try {
    const url = new URL(absoluteUrl(item.contentDetailUrl));
    if (url.username || url.password || /[?#]/.test(url.href) || !isNtulearnUrl(url)) return null;
    const rawPath = item.contentDetailUrl.replace(/^https:\/\/[^/]+/, "");
    if (!CONTENT_DETAIL_PATH.test(rawPath)) return null;
    const parts = url.pathname.match(CONTENT_DETAIL_PATH);
    if (
      parts &&
      decodeURIComponent(parts[1]) === courseId &&
      decodeURIComponent(parts[2]) === detail.linkSourceId
    ) {
      return detail.linkSourceId;
    }
  } catch {}
  return null;
}

// Course copies can retain stale resource IDs and authoring-session URLs in data-bbfile.
// Outbound links can carry the same attribute.
function embeddedUrl(embedded, element) {
  const link = element.match(ELEMENT_LINK)?.[1];
  const url = link && decodeHtmlEntities(link);
  if (isSupplied(url) && isNtulearnUrl(url)) return url;

  if (isSupplied(embedded.viewerUrl)) return embedded.viewerUrl.split("?")[0];
  return isSupplied(embedded.resourceUrl) ? embedded.resourceUrl : null;
}

// Missing player fields can contain the literal string "undefined".
export function isSupplied(value) {
  return typeof value === "string" && value !== "" && value !== "undefined" && value !== "null";
}

function decodeHtmlEntities(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}
