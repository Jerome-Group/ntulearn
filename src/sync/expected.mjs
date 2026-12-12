import { announcementAttachments } from "../ntulearn/announcement-attachments.mjs";
import { courseUrl } from "../ntulearn/urls.mjs";
import { itemPresentationOf, isFolder } from "../ntulearn/content.mjs";
import {
  announcementDocument,
  contentDocument,
  courseDocument,
  isoDate,
  uncopiedDocument,
} from "./markdown.mjs";
import { orderedName, safeSegment } from "./paths.mjs";
import { attachmentPlacement, placedFile, placementsIn } from "./placement.mjs";

const COURSE_DOCUMENT = "Course.md";
const FOLDER_DOCUMENT = "_NTULearn.md";
const ANNOUNCEMENTS_FOLDER = "Announcements";

const DESTINATION_ROOT = { trail: "", segments: [] };
const ANNOUNCEMENTS = { trail: ANNOUNCEMENTS_FOLDER, segments: [ANNOUNCEMENTS_FOLDER] };

export async function* expectedFiles({ client, courseId, snapshot }) {
  yield {
    kind: "document",
    placement: placedFile(DESTINATION_ROOT, COURSE_DOCUMENT),
    content: courseDocument(snapshot.course),
  };

  const placements = placementsIn(snapshot.items);
  for (const item of snapshot.items) {
    const placement = placements.get(item.id);
    if (isFolder(item)) yield* expectedOfFolder(item, placement);
    else yield* expectedOfItem({ client, courseId, item, placement });
  }

  for (const announcement of snapshot.announcements ?? []) {
    yield {
      kind: "document",
      announcement,
      placement: announcementPlacement(announcement),
      content:
        announcementDocument(announcement) +
        `\n[Upstream course](${courseUrl(encodeURIComponent(courseId))})\n`,
    };
    for (const attachment of announcementAttachments(snapshot.course, announcement)) {
      yield {
        kind: "attachment",
        item: { id: `announcement:${announcement.id}`, modifiedDate: announcement.modifiedDate },
        attachment,
        placement: placedFile(
          {
            trail: ANNOUNCEMENTS_FOLDER,
            segments: [ANNOUNCEMENTS_FOLDER, safeSegment(announcement.id)],
          },
          safeSegment(attachment.fileName),
          attachment.fileName,
        ),
      };
    }
  }
}

function* expectedOfFolder(item, placement) {
  yield { kind: "folder", placement };

  const page = contentDocument(item);
  if (page) {
    yield {
      kind: "document",
      item,
      placement: placedFile(placement, FOLDER_DOCUMENT),
      content: page,
    };
  }
}

async function* expectedOfItem({ client, courseId, item, placement }) {
  const page = contentDocument(item, itemPresentationOf(item, { courseId }));
  const document = placedFile(
    placement,
    `${orderedName(item.position, item.title)}.md`,
    `${item.title}.md`,
  );
  if (page) yield { kind: "document", item, placement: document, content: page };

  let attached = false;
  const attachments = await client.readAttachments(courseId, item);
  for (const attachment of attachments) {
    attached = true;
    yield {
      kind: "attachment",
      item,
      attachment,
      placement: attachmentPlacement(placement, item, attachment),
    };
  }

  if (page || attached) return;
  yield {
    kind: "uncopied",
    placement: document,
    content: uncopiedDocument(item, placement.trail),
  };
}

function announcementPlacement(announcement) {
  const date = isoDate(announcement.createdDate || announcement.modifiedDate)?.slice(0, 10);
  return placedFile(
    ANNOUNCEMENTS,
    `${date ?? "undated"} ${safeSegment(announcement.title)}.md`,
    `${announcement.title}.md`,
  );
}

export function ambiguousPaths(expected) {
  const counts = new Map();
  for (const each of expected) {
    if (each.kind === "folder") continue;
    const path = comparablePath(each.placement, each.sourcePath);
    counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, count]) => count > 1).map(([path]) => path));
}

export function comparablePath(placement, sourcePath) {
  const segments = sourcePath ? sourcePath.split("/") : placement.segments;
  return segments.map((segment) => safeSegment(segment).toLowerCase()).join("/");
}
