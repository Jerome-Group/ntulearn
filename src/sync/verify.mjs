import { ambiguousPaths, comparablePath, expectedFiles } from "./expected.mjs";
import { isFilePresent } from "./files.mjs";
import { resolveSourceEditions } from "./source-editions.mjs";
import { numberingOf } from "./numbering.mjs";
import { assertDestinationPath, safeResolve } from "./paths.mjs";

const NOT_COVERED = [
  "Counts cover only this walk. They exclude unread announcements and refused courses.",
  "External tools, video streams, conversations and sync receipts are outside the count.",
  "Presence does not prove byte integrity. A truncated or edited file can count as present.",
  "Renumbered includes alternate numbered names and recorded source placements.",
];

const COUNTED_CATEGORIES = ["announcements"];

const COUNTED_AS = { attachment: "attachments", document: "documents", uncopied: "documents" };

export async function verifyCourse({ client, course }) {
  const snapshot = await client.readCourse(course.courseId);
  const counted = { attachments: 0, documents: 0 };
  const expected = [];
  let walked = [];
  const countable = [];
  const missing = [];
  const renumbered = [];

  for await (const each of expectedFiles({ client, courseId: course.courseId, snapshot })) {
    walked.push(each);
  }
  walked = await resolveSourceEditions({ walked, destination: course.destination, verify: true });
  for (const each of walked) {
    const number = COUNTED_AS[each.kind];
    if (number) {
      counted[number]++;
      countable.push(each);
    }
    expected.push(each.placement.segments);
  }

  const numbering = numberingOf(course.destination, expected);

  const ambiguous = ambiguousPaths(walked);
  for (const each of countable) {
    const placement = each.placement;
    const { file, trail, path, segments } = placement;
    if (each.sourceFailure || ambiguous.has(comparablePath(placement, each.sourcePath))) {
      missing.push({
        file,
        trail,
        path,
        reason:
          each.sourceFailure === "SOURCE_REVISION_UNRESOLVED"
            ? "current source revision unproven"
            : "ambiguous destination name",
      });
      continue;
    }
    const target = each.sourcePath
      ? safeResolve(course.destination, ...each.sourcePath.split("/"))
      : safeResolve(course.destination, ...segments);
    await assertDestinationPath(course.destination, target);
    if (await isFilePresent(target)) {
      if (each.sourcePath && each.sourcePath !== path)
        renumbered.push({ file, trail, path, onDisk: each.sourcePath });
      continue;
    }

    const onDisk = await numbering.find(segments);
    if (onDisk) renumbered.push({ file, trail, path, onDisk });
    else missing.push({ file, trail, path });
  }

  const files = counted.attachments + counted.documents;
  const unread = COUNTED_CATEGORIES.filter((category) => snapshot.unavailable?.[category]);

  return {
    key: course.key,
    course: snapshot.course.displayName,
    destination: course.destination,
    files,
    ...counted,
    present: files - missing.length,
    missing,
    ...(renumbered.length ? { renumbered } : {}),
    ...(unread.length ? { unread } : {}),
  };
}

export function verifyReport(courses, refused = []) {
  const files = total(courses, "files");
  const present = total(courses, "present");
  const renumbered = courses.reduce(
    (running, course) => running + (course.renumbered?.length ?? 0),
    0,
  );
  return {
    files,
    attachments: total(courses, "attachments"),
    documents: total(courses, "documents"),
    present,
    ...(renumbered ? { renumbered } : {}),
    complete: present === files,
    courses,
    ...(refused.length ? { refused } : {}),
    notCovered: NOT_COVERED,
  };
}

function total(courses, field) {
  return courses.reduce((running, course) => running + course[field], 0);
}
