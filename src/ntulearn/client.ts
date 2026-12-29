import { instructorTopic, topicFile } from "./discussion.ts";
import { type Accept, visitEmbeds } from "../media/players.ts";
import type { Embed } from "../media/embeds.ts";
import type { Site } from "../config.ts";
import { gallery, type VisitGallery } from "../media/gallery.ts";
import { request as playwrightRequest } from "playwright";
import type { APIRequestContext, APIResponse } from "playwright";
import { z } from "zod";
import { Problem } from "../config.ts";
import { UnavailableDownload, attachedFileOf, attachmentsOf, isFile, isFolder } from "./content.ts";
import {
  announcementSchema,
  conversationSchema,
  courseSchema,
  idSchema,
  itemSchema,
  parseCampus,
} from "./schema.ts";
import type { Attachment, Course, Announcement, Item } from "./schema.ts";
import { closeContext, openSignedInContext, SessionRequired } from "./session.ts";
import { courseUrl, isCampusUrl, isSignInUrl, parseUrl } from "./urls.ts";

export type { Attachment, Course, Announcement, Item } from "./schema.ts";
export { SessionRequired } from "./session.ts";

const PAGE_SIZE = 1_000;
const PAGE_LIMIT = 1_000;
const ROOT = "ROOT";
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const WEBDAV = "/bbcswebdav/";
const FILE_HOST = /^alt-[0-9a-f]{13}\.blackboard\.com$/;
const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);

const collectionSchema = z.object({
  results: z.array(z.unknown()),
  paging: z.object({ nextPage: z.string().nullish() }).nullish(),
});
const membershipLabel = z
  .string()
  .refine((value) => value.trim().length > 0)
  .optional()
  .catch(undefined);
const availabilityHint = z.union([z.string(), z.boolean()]);
const membershipSchema = z.object({
  courseId: idSchema.optional(),
  course: z.object({
    id: idSchema,
    displayId: membershipLabel,
    displayName: membershipLabel,
    effectiveAvailability: z
      .union([
        availabilityHint,
        z.object({ available: availabilityHint }).transform(({ available }) => available),
      ])
      .nullish()
      .catch(null),
  }),
});

type MembershipCourse = {
  id: string;
  displayId: string | undefined;
  displayName: string | undefined;
  available: string | boolean | null;
  url: string;
};

export type CourseSnapshot = {
  course: Course;
  announcements: Announcement[];
  items: Item[];
  unavailable: { announcements: boolean; conversations: boolean };
};

export class CourseRefused extends Error {
  constructor() {
    super("NTULearn refused this course (HTTP 403). It may be closed or no longer enrolled.");
    this.name = "CourseRefused";
  }
}

export class CourseLocked extends CourseRefused {}

export async function openClient(profilePath: string) {
  const { context, token } = await openSignedInContext(profilePath);
  const request = context.request;
  const read = (address: URL, optional = false) => readJson(request, address, token, optional);

  async function listMemberships() {
    const response = await read(campusAddress("/learn/api/v1/users/me"));
    const { id } = parseCampus(z.object({ id: idSchema }), response, "user identity");
    const { rows } = await readCollection(
      read,
      `/learn/api/v1/users/${encodeURIComponent(id)}/memberships` +
        `?expand=course.effectiveAvailability,course.permissions,courseRole` +
        `&includeCount=true&limit=${PAGE_SIZE * 10}`,
      z.unknown(),
    );
    const courses: MembershipCourse[] = [];
    const issues: string[] = [];
    const ids = new Set<string>();
    for (const [index, row] of rows.entries()) {
      const label = `Membership row ${index + 1}`;
      const membership = membershipSchema.safeParse(row);
      if (!membership.success) {
        issues.push(`${label} has a missing or invalid course identity.`);
        continue;
      }
      const { courseId, course } = membership.data;
      if (courseId !== undefined && courseId !== course.id) {
        issues.push(`${label} has mismatched course identities.`);
        continue;
      }
      if (ids.has(course.id)) {
        issues.push(`${label} has a duplicate course identity.`);
        continue;
      }
      ids.add(course.id);
      courses.push({
        id: course.id,
        displayId: course.displayId,
        displayName: course.displayName,
        available: course.effectiveAvailability ?? null,
        url: courseUrl(course.id),
      });
    }
    return { courses, issues };
  }

  async function readCourse(courseId: string): Promise<CourseSnapshot> {
    const site = coursePath(courseId);
    const course = parseCampus(courseSchema, await read(campusAddress(site)), "course");
    if (course.id !== courseId)
      throw new Error("NTULearn returned a different course than requested.");
    const [announcements, conversations, items] = await Promise.all([
      readCollection(
        read,
        `${site}/announcements?limit=${PAGE_SIZE}&offset=0&sort=startDateRestriction(desc)`,
        announcementSchema,
        true,
      ),
      readCollection(
        read,
        `${site}/conversations?limit=${PAGE_SIZE}&offset=0`,
        conversationSchema,
        true,
      ),
      readTree(read, site),
    ]);
    for (const collection of [announcements.rows, conversations.rows]) {
      const ids = new Set<string>();
      for (const { id } of collection) recordId(ids, id);
    }
    return {
      course,
      announcements: announcements.rows,
      items,
      unavailable: { announcements: announcements.unread, conversations: conversations.unread },
    };
  }

  async function readAttachments(courseId: string, item: Item): Promise<Attachment[]> {
    let attached = attachedFileOf(item);
    // The Summary view can omit the file even when the item also has body embeds.
    if (isFile(item) && !attached) {
      const address = campusAddress(
        `${coursePath(courseId)}/contents/${encodeURIComponent(item.id)}?expand=gradebookCategory`,
      );
      const detail = parseCampus(itemSchema, await read(address), "file item");
      if (detail.id !== item.id) throw new Error("NTULearn returned a different file item.");
      attached = attachedFileOf(detail);
      if (!attached && detail.contentDetail?.["resource/x-bb-file"]?.file?.viewerUrl)
        throw new UnavailableDownload();
      if (!attached) throw new Error("NTULearn did not return the attachment for a file item.");
    }
    return attachmentsOf(item, attached);
  }

  return {
    close: () => closeContext(context),
    listMemberships,
    async readTopic(course: Course, id: string) {
      const address = campusAddress(coursePath(course.id) + "/contents/" + encodeURIComponent(id));
      const raw = await read(address, true);
      if (raw === UNREAD) throw new Problem("Course link unavailable.");
      const target = parseCampus(itemSchema, raw, "file item");
      if (target.id !== id) throw new Problem("Mismatched course link.");
      if (target.contentHandler !== "resource/x-bb-forumlink") return null;
      return instructorTopic(context, course, target);
    },
    embeds: (snapshot: CourseSnapshot, site: Site, entries: Embed[], accept: Accept) =>
      visitEmbeds(context, snapshot, site, entries, accept),
    gallery: (snapshot: CourseSnapshot, visit?: VisitGallery) => gallery(context, snapshot, visit),
    listCourses: async () => (await listMemberships()).courses,
    readCourse,
    readAttachments,
    download: (attachment: Attachment) => download(request, attachment),
  };
}

type Read = (address: URL, optional?: boolean) => Promise<unknown>;
const UNREAD = Symbol("optional collection refused");

async function readJson(
  request: APIRequestContext,
  address: URL,
  token: string,
  optional: boolean,
): Promise<unknown> {
  const response = await get(request, address, {
    Accept: "application/json",
    "X-Blackboard-XSRF": token,
  });
  try {
    const status = response.status();
    checkSession(response, address);
    if (optional && (status === 403 || status === 404)) return UNREAD;
    if (status === 403 && address.pathname.startsWith("/learn/api/v1/courses/")) {
      throw new CourseRefused();
    }
    if (!response.ok()) throw new Error(`NTULearn read failed (HTTP ${status}).`);
    try {
      const value: unknown = await response.json();
      return value;
    } catch {
      throw new Error("NTULearn returned invalid JSON.");
    }
  } finally {
    await dispose(response);
  }
}

async function readCollection<T>(
  read: Read,
  firstPage: string,
  schema: z.ZodType<T>,
  optional = false,
): Promise<{ rows: T[]; unread: boolean }> {
  const start = campusAddress(firstPage);
  let address: URL | null = start;
  const rows: T[] = [];
  const seen = new Set<string>();
  const rowArray = z.array(schema);
  while (address) {
    const otherEndpoint =
      address.pathname.startsWith("/learn/api/") && address.pathname !== start.pathname;
    if (otherEndpoint || isSignInUrl(address) || seen.has(address.href) || seen.size >= PAGE_LIMIT)
      throw new Error("NTULearn collection pagination is invalid or exceeds its bound.");
    seen.add(address.href);
    const value = await read(address, optional);
    if (value === UNREAD) return { rows, unread: true };
    const page = parseCampus(collectionSchema, value, "collection page");
    for (const row of parseCampus(rowArray, page.results, "collection rows")) rows.push(row);
    const next = page.paging?.nextPage;
    address = next == null || next === "" ? null : campusAddress(next, address);
  }
  return { rows, unread: false };
}

async function readTree(read: Read, site: string): Promise<Item[]> {
  const items: Item[] = [];
  const ids = new Set([ROOT]);
  const folders = [ROOT];
  for (const parent of folders) {
    const { rows } = await readCollection(
      read,
      `${site}/contents/${encodeURIComponent(parent)}/children` +
        `?@view=Summary&expand=assignedGroups,selfEnrollmentGroups.group,gradebookCategory` +
        `&includeInActivityTracking=false&limit=${PAGE_SIZE}&offset=0`,
      itemSchema,
    );
    for (const item of rows) {
      recordId(ids, item.id);
      if (parent !== ROOT && item.parentId != null && item.parentId !== parent)
        throw new Error("NTULearn returned an item under a different parent.");
      items.push({ ...item, parentId: parent });
      if (isFolder(item)) folders.push(item.id);
    }
  }
  return items;
}

function recordId(ids: Set<string>, id: string): void {
  if (ids.has(id)) throw new Error("NTULearn returned a duplicate source identity.");
  ids.add(id);
}

function coursePath(courseId: string): string {
  return `/learn/api/v1/courses/${encodeURIComponent(parseCampus(idSchema, courseId, "course identity"))}`;
}

function campusAddress(value: string, base?: URL): URL {
  const address = parseUrl(value, base?.href);
  if (address) address.hash = "";
  if (!isCampusUrl(address)) throw new Error("NTULearn returned an invalid campus address.");
  return address;
}

async function download(request: APIRequestContext, attachment: Attachment): Promise<Buffer> {
  let address = campusAddress(attachment.resourceUrl);
  const campusOrigin = address.origin;
  const seen = new Set<string>();
  let alternate: APIRequestContext | undefined;
  try {
    while (seen.size < 10 && !seen.has(address.href)) {
      seen.add(address.href);
      const campus = address.origin === campusOrigin;
      const active = campus ? request : (alternate ??= await openAlternateDownload());
      const response = await get(active, address);
      try {
        if (campus) {
          checkSession(response, address);
        } else if (parseUrl(response.url())?.href !== address.href) {
          throw new Error("NTULearn returned an invalid attachment response address.");
        }
        const status = response.status();
        if (REDIRECTS.has(status)) {
          address = attachmentRedirect(address, response.headers()["location"] ?? "", campus);
          continue;
        }
        if (status !== 200 || response.headers()["content-range"])
          throw new Error(`NTULearn did not return a full attachment (HTTP ${status}).`);
        const type = response.headers()["content-type"];
        if (
          isHtml(type) &&
          !isHtml(attachment.mimeType) &&
          !/\.(?:html?|xhtml)$/i.test(
            attachment.fileName || attachment.linkName || attachment.displayName || "",
          )
        ) {
          throw new Error("NTULearn returned a web page instead of the requested attachment.");
        }
        try {
          return await response.body();
        } catch {
          throw new Error("Could not read the NTULearn attachment body.");
        }
      } finally {
        await dispose(response);
      }
    }
    throw new Error("NTULearn attachment redirect is invalid or exceeds its bound.");
  } finally {
    if (alternate) {
      try {
        await alternate.dispose();
      } catch {
        throw new Error("Could not release the NTULearn attachment request context.");
      }
    }
  }
}

function attachmentRedirect(source: URL, location: string, campus: boolean): URL {
  const target = parseUrl(location, source.href);
  if (target) target.hash = "";
  if (campus && isCampusUrl(target)) return target;

  if (
    target &&
    target.protocol === "https:" &&
    !target.port &&
    !target.username &&
    !target.password &&
    (target.pathname.startsWith(WEBDAV) ||
      (source.pathname === target.pathname &&
        topicFile(decodeURIComponent(source.pathname.split("/")[3] ?? ""), source.pathname) !==
          null)) &&
    (campus
      ? FILE_HOST.test(target.hostname) && target.pathname === source.pathname
      : target.origin === source.origin)
  ) {
    return target;
  }
  throw new Problem(
    "NTULearn returned an unsupported attachment redirect. Check for an upstream file-host change.",
  );
}

async function openAlternateDownload(): Promise<APIRequestContext> {
  try {
    return await playwrightRequest.newContext();
  } catch {
    throw new Error("Could not open the NTULearn attachment request context.");
  }
}

function isHtml(type: string | null | undefined): boolean {
  return HTML_TYPES.has(type?.split(";")[0]?.trim().toLowerCase() ?? "");
}

function checkSession(response: APIResponse, address: URL): void {
  const final = parseUrl(response.url());
  const location = response.headers()["location"];
  if (
    response.status() === 401 ||
    isSignInUrl(address) ||
    isSignInUrl(final) ||
    (REDIRECTS.has(response.status()) && location && isSignInUrl(parseUrl(location, address.href)))
  ) {
    throw new SessionRequired();
  }
  if (!isCampusUrl(final)) throw new Error("NTULearn returned an invalid response address.");
}

async function get(
  request: APIRequestContext,
  address: URL,
  headers?: Record<string, string>,
): Promise<APIResponse> {
  try {
    return await request.get(address.href, { maxRedirects: 0, headers });
  } catch {
    throw new Error("Could not read from NTULearn.");
  }
}

async function dispose(response: APIResponse): Promise<void> {
  try {
    await response.dispose();
  } catch {
    throw new Error("Could not release the NTULearn response.");
  }
}
