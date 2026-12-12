import { worksheetLinks } from "./announcement-attachments.ts";
import { embedSchema } from "./schema.ts";
import type { Attachment, Item } from "./schema.ts";
import { courseUrl, isCampusUrl, parseUrl } from "./urls.ts";

const FILE_HANDLER = "resource/x-bb-file";
const ASSESSMENT_HANDLER = "resource/x-bb-asmt-test-link";
const COURSE_LINK_HANDLER = "resource/x-bb-courselink";
const EMBED = /<(?:a|img)\b[^>]*\bdata-bbfile="([^"]+)"[^>]*>/g;
const ELEMENT_LINK = /\b(?:href|src)="([^"]+)"/;
const CONTENT_DETAIL_PATH = /^\/learn\/api\/v1\/courses\/([^/]+)\/contents\/([^/]+)$/;

export class UnavailableDownload extends Error {}

export type Presentation =
  | { kind: "assessment-card"; dueDate: string | null; courseUrl: string }
  | { kind: "course-link"; targetContentId: string; courseUrl: string }
  | { kind: "external-link"; url: string };

export function isFolder(item: Item): boolean {
  return (
    item.contentHandler === "resource/x-bb-folder" ||
    Object.values(item.contentDetail ?? {}).some((detail) => detail?.isFolder === true)
  );
}

export function isFile(item: Item): boolean {
  return item.contentHandler === FILE_HANDLER;
}

export function attachedFileOf(item: Item): Attachment | null {
  const attached = item.contentDetail?.[FILE_HANDLER]?.file;
  if (!attached || !isSupplied(attached.permanentUrl)) return null;
  return attachmentAt(attached, attached.permanentUrl);
}

export function attachmentsOf(item: Item, attached = attachedFileOf(item)): Attachment[] {
  const files = new Map<string, Attachment>();
  if (attached) files.set(requireAttachmentAddress(attached.resourceUrl), attached);

  const html = `${item.body?.rawText ?? ""}\n${item.body?.displayText ?? ""}`;
  for (const [element, encoded] of html.matchAll(EMBED)) {
    if (encoded === undefined) continue;
    const link = element.match(ELEMENT_LINK)?.[1];
    const elementUrl = link && decodeHtmlEntities(link);
    const embedded = readEmbed(decodeHtmlEntities(encoded));
    if (!embedded) {
      if (elementUrl && parseUrl(elementUrl)?.pathname.startsWith("/bbcswebdav/")) {
        throw new Error("NTULearn returned invalid embedded file metadata.");
      }
      continue;
    }
    // A copied course page may retain the author's upload URL or an older file ID.
    const resourceUrl =
      (isSupplied(elementUrl) && isCampusUrl(parseUrl(elementUrl)) ? elementUrl : null) ??
      (isSupplied(embedded.viewerUrl) ? embedded.viewerUrl.split("?")[0] : embedded.resourceUrl);
    if (isSupplied(resourceUrl)) {
      const key = requireAttachmentAddress(resourceUrl);
      files.set(key, { ...files.get(key), ...attachmentAt(embedded, resourceUrl) });
    }
  }
  worksheetLinks(item, files);
  return [...files.values()];
}

function attachmentAt(
  { id, fileId, fileSize, fileName, linkName, displayName, mimeType }: AttachmentMetadata,
  resourceUrl: string,
): Attachment {
  return {
    resourceUrl,
    ...(isSupplied(id) && { id }),
    ...(isSupplied(fileId) && { fileId }),
    ...(fileSize != null && { fileSize }),
    ...(isSupplied(fileName) && { fileName }),
    ...(isSupplied(linkName) && { linkName }),
    ...(isSupplied(displayName) && { displayName }),
    ...(isSupplied(mimeType) && { mimeType }),
  };
}

type AttachmentMetadata = Omit<Attachment, "resourceUrl">;

function requireAttachmentAddress(resourceUrl: string): string {
  const address = parseUrl(resourceUrl);
  if (!isCampusUrl(address)) throw new Error("NTULearn returned an invalid attachment address.");
  return address.href;
}

export function readEmbed(value: string | null) {
  if (!value) return null;
  try {
    const json: unknown = JSON.parse(value);
    const result = embedSchema.safeParse(json);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function attachmentName(item: Item, attachment: Attachment): string {
  return (
    attachment.fileName || attachment.linkName || attachment.displayName || `${item.title}.bin`
  );
}

export function itemPresentationOf(item: Item, courseId: string): Presentation | null {
  if (isFolder(item)) return null;
  const detail = item.contentDetail?.[item.contentHandler ?? ""];
  if (
    item.contentHandler === ASSESSMENT_HANDLER &&
    detail?.test &&
    typeof detail.test === "object" &&
    !Array.isArray(detail.test)
  ) {
    const dueDate = personalDueDate(item.genericReadOnlyData?.dueDate);
    if (dueDate || item.genericReadOnlyData?.dueDate == null)
      return { kind: "assessment-card", dueDate, courseUrl: courseUrl(courseId) };
  }
  if (item.contentHandler === "resource/x-bb-asmt-survey-link" && detail) {
    return { kind: "assessment-card", dueDate: null, courseUrl: courseUrl(courseId) };
  }
  if (
    item.contentHandler === COURSE_LINK_HANDLER &&
    detail?.linkSourceTable === "CONTENT" &&
    detail.courseContent === item.id &&
    isSupplied(detail.linkSourceId) &&
    detail.linkSourceId !== item.id &&
    isSupplied(item.contentDetailUrl) &&
    confirmsCourseLink(item.contentDetailUrl, courseId, detail.linkSourceId)
  ) {
    return {
      kind: "course-link",
      targetContentId: detail.linkSourceId,
      courseUrl: courseUrl(courseId),
    };
  }

  const first = Object.values(item.contentDetail ?? {})[0];
  const link = [first?.url, first?.launchUrl, first?.launchLink, first?.placement?.launchLink].find(
    isSupplied,
  );
  if (!link) return null;
  const url = parseUrl(link);
  if (!url || !["https:", "http:", "mailto:", "tel:"].includes(url.protocol)) {
    throw new Error("NTULearn returned an invalid content link.");
  }
  return { kind: "external-link", url: url.href };
}

function personalDueDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const parts = value.match(
    /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/,
  );
  if (!parts) return null;
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= (days[month - 1] ?? 0) ? new Date(value).toISOString() : null;
}

function confirmsCourseLink(value: string, courseId: string, targetId: string): boolean {
  const url = parseUrl(value);
  if (!isCampusUrl(url) || /[?#]/.test(url.href)) return false;
  const rawPath = value.replace(/^https:\/\/[^/]+/, "");
  const match = rawPath.match(CONTENT_DETAIL_PATH);
  if (!match?.[1] || !match[2] || rawPath !== url.pathname) return false;
  try {
    return decodeURIComponent(match[1]) === courseId && decodeURIComponent(match[2]) === targetId;
  } catch {
    return false;
  }
}

export function isSupplied(value: unknown): value is string {
  return (
    typeof value === "string" && value.trim() !== "" && value !== "undefined" && value !== "null"
  );
}

function decodeHtmlEntities(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}
