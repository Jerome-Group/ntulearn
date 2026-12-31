import { dirname, relative } from "node:path";
import { SessionRequired } from "../ntulearn/session.ts";
import type { Topic } from "../ntulearn/discussion.ts";
import { announcementAttachments } from "../ntulearn/announcement-attachments.ts";
import type { Attachment, Item, openClient } from "../ntulearn/client.ts";
import {
  UnavailableDownload,
  attachmentName,
  isFolder,
  itemPresentationOf,
} from "../ntulearn/content.ts";
import { courseUrl } from "../ntulearn/urls.ts";
import { orderedName, safeSegment } from "../paths.ts";
import { announcementDocument, contentDocument, courseDocument, isoDate } from "./markdown.ts";

export type Expected = { path: string } & (
  | { kind: "course"; content: string }
  | { kind: "uncopied" }
  | { kind: "page" | "announcement"; id: string; content: string; topic?: Topic }
  | {
      kind: "attachment";
      itemId: string;
      modifiedDate?: string | number | null;
      attachment: Attachment;
    }
);

type Unread = "announcements" | "conversations";
type Campus = Awaited<ReturnType<typeof openClient>>;
export type SiteReader = Pick<Campus, "readCourse" | "readAttachments"> &
  Partial<Pick<Campus, "readTopic">>;

const ANNOUNCEMENTS = "Announcements";
const ROOT = "ROOT";

export async function readSite(
  client: SiteReader,
  courseId: string,
): Promise<{ files: Expected[]; unread: Unread[]; emptyListing: boolean }> {
  const { course, items, announcements, unavailable } = await client.readCourse(courseId);
  if (course.id !== courseId)
    throw new Error("NTULearn returned a different course than requested.");
  const byId = new Map(items.map((item) => [item.id, item]));
  if (byId.size !== items.length || byId.has(ROOT)) {
    throw new Error("NTULearn returned a duplicate content identity.");
  }
  const files: Expected[] = [];
  const folderPaths = new Set<string>();
  files.push({ kind: "course", path: "Course.md", content: courseDocument(course) });
  for (const item of items) {
    const folders = containingFolders(item, byId);
    const directory = folders.map((folder) => orderedName(folder.position, folder.title));
    const folder = isFolder(item);
    const path = [
      ...directory,
      folder ? "_NTULearn.md" : orderedName(item.position, item.title) + ".md",
    ].join("/");
    if (folder) {
      const key = directory.map((part) => part.toLowerCase()).join("/");
      if (folderPaths.has(key)) throw new Error("NTULearn returned ambiguous content folders.");
      folderPaths.add(key);
    }
    const presentation = itemPresentationOf(item, courseId);
    let topic: Topic | null = null;
    if (client.readTopic && presentation?.kind === "course-link") {
      try {
        topic = await client.readTopic(course, presentation.targetContentId);
        if (topic?.incomplete) files.push({ kind: "uncopied", path });
      } catch (error) {
        if (error instanceof SessionRequired) throw error;
        files.push({ kind: "uncopied", path });
      }
    }
    const page = topic ? "# " + item.title : contentDocument(item, presentation);
    if (page)
      files.push({ kind: "page", id: item.id, path, content: page, ...(topic && { topic }) });
    if (folder) continue;

    let attachments;
    try {
      attachments = await client.readAttachments(courseId, item);
    } catch (error) {
      if (!(error instanceof UnavailableDownload)) throw error;
      files.push({ kind: "uncopied", path });
      continue;
    }
    if (topic) attachments.push(...topic.files.map((f) => f.attachment));
    for (const attachment of attachments) {
      files.push({
        kind: "attachment",
        itemId: item.id,
        modifiedDate: topic ? undefined : item.modifiedDate,
        attachment,
        path: [...directory, orderedName(item.position, attachmentName(item, attachment))].join(
          "/",
        ),
      });
    }
    if (!page && attachments.length === 0) {
      files.push({ kind: "uncopied", path });
    }
  }

  const announcementIds = new Set<string>();
  let unreadAnnouncements = unavailable.announcements;
  for (const announcement of announcements) {
    if (announcementIds.has(announcement.id))
      throw new Error("NTULearn returned a duplicate announcement identity.");
    announcementIds.add(announcement.id);
    if (announcement.body?.displayText == null && announcement.body?.rawText == null) {
      unreadAnnouncements = true;
      continue;
    }
    const day = isoDate(announcement.createdDate || announcement.modifiedDate)?.slice(0, 10);
    files.push({
      kind: "announcement",
      id: announcement.id,
      path: `${ANNOUNCEMENTS}/${safeSegment(day ?? "undated")} ${safeSegment(announcement.title)}.md`,
      content: announcementDocument(announcement) + `\n[Upstream course](${courseUrl(courseId)})\n`,
    });
    const attachments = announcementAttachments(course, announcement);
    if (attachments.length > 0) {
      const directory = `${ANNOUNCEMENTS}/${safeSegment(announcement.id)}`;
      for (const attachment of attachments) {
        files.push({
          kind: "attachment",
          itemId: `announcement:${announcement.id}`,
          modifiedDate: announcement.modifiedDate,
          attachment,
          path: `${directory}/${safeSegment(attachment.fileName ?? "")}`,
        });
      }
    }
  }

  const unread: Unread[] = [];
  if (unreadAnnouncements) unread.push("announcements");
  if (unavailable.conversations) unread.push("conversations");
  return { files, unread, emptyListing: items.every(isFolder) && announcements.length === 0 };
}

export function withTopicLinks<T extends Extract<Expected, { id: string } | { itemId: string }>>(
  file: T,
  paths: Map<Attachment, string>,
): T {
  if (file.kind !== "page" || !file.topic) return file;
  const { body, files, url } = file.topic;
  const sections = [file.content, body];
  for (const { attachment, image } of files) {
    const name = (attachment.fileName ?? "Attachment").replace(/[[\]]/g, "");
    const path = paths.get(attachment);
    if (!path) {
      sections.push("Attachment unavailable · " + name);
      continue;
    }
    const target = relative(dirname(file.path), path).split("/").map(encodeURIComponent).join("/");
    sections.push((image ? "!" : "") + "[" + name + "](<" + target + ">)");
  }
  sections.push("[Instructor topic](" + url + ")");
  return { ...file, content: sections.filter(Boolean).join("\n\n") + "\n" };
}

function containingFolders(item: Item, byId: Map<string, Item>): Item[] {
  const folders = isFolder(item) ? [item] : [];
  const seen = new Set([item.id]);
  let parentId = item.parentId;
  while (parentId && parentId !== ROOT) {
    const parent = byId.get(parentId);
    if (seen.has(parentId) || !parent || !isFolder(parent))
      throw new Error("NTULearn returned an invalid content tree.");
    seen.add(parentId);
    folders.push(parent);
    parentId = parent.parentId;
  }
  return folders.reverse();
}
