import { announcementAttachments } from "../ntulearn/announcement-attachments.ts";
import type { Attachment, Item, openClient } from "../ntulearn/client.ts";
import { attachmentName, isFolder, itemPresentationOf } from "../ntulearn/content.ts";
import { courseUrl } from "../ntulearn/urls.ts";
import { orderedName, safeSegment } from "../paths.ts";
import { announcementDocument, contentDocument, courseDocument, isoDate } from "./markdown.ts";

export type Expected = { path: string } & (
  | { kind: "course"; content: string }
  | { kind: "uncopied" }
  | { kind: "page" | "announcement"; id: string; content: string }
  | {
      kind: "attachment";
      itemId: string;
      modifiedDate?: string | number | null;
      attachment: Attachment;
    }
);

type Unread = "announcements" | "conversations";
type SiteReader = Pick<Awaited<ReturnType<typeof openClient>>, "readCourse" | "readAttachments">;

const ANNOUNCEMENTS = "Announcements";
const ROOT = "ROOT";

export async function readSite(
  client: SiteReader,
  courseId: string,
): Promise<{ files: Expected[]; unread: Unread[] }> {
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
    const page = contentDocument(item, itemPresentationOf(item, courseId));
    if (page) files.push({ kind: "page", id: item.id, path, content: page });
    if (folder) continue;

    const attachments = await client.readAttachments(courseId, item);
    for (const attachment of attachments) {
      files.push({
        kind: "attachment",
        itemId: item.id,
        modifiedDate: item.modifiedDate,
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
  return { files, unread };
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
