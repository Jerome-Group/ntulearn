import { join } from "node:path";
import { z } from "zod";
import { Problem, type Site } from "./config.ts";
import { inside, inspectFile, readBounded, sha256, writeAtomic } from "./sync/files.ts";

export const STATUS = "Sync status.json";
export const MANIFEST = "Source manifest.json";
export const MAX_MANIFEST = 32 * 1024 * 1024;
export const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const stamp = z.iso
  .datetime({ precision: 3 })
  .refine((value) => new Date(value).toISOString() === value);
export const count = z.int().nonnegative();
const counts = z.strictObject({
  downloaded: count,
  skipped: count,
  markdown: count,
  uncopied: count,
  failures: count,
});
export const emptyCounts = () => ({
  downloaded: 0,
  skipped: 0,
  markdown: 0,
  uncopied: 0,
  failures: 0,
});
export const feeds = z
  .array(z.enum(["announcements", "conversations"]))
  .refine((values) =>
    values.every(
      (value, index) =>
        !index || (values[index - 1] === "announcements" && value === "conversations"),
    ),
  );
export const common = {
  schemaVersion: z.literal(2),
  producer: z.literal("ntulearn"),
  attemptId: z.uuidv4(),
  startedAt: stamp,
  finishedAt: stamp.nullable(),
};
export const receiptSchema = z
  .strictObject({
    ...common,
    siteId: digest,
    status: z.enum(["running", "complete", "partial", "refused", "failed"]),
    lastSuccessfulAt: stamp.nullable(),
    counts,
    unread: feeds,
    manifestSha256: digest.nullable(),
    verification: z.enum(["pending", "passed", "failed", "skipped"]),
  })
  .refine((r) => {
    if (r.finishedAt && r.finishedAt < r.startedAt) return false;
    if (r.status !== "complete" && r.lastSuccessfulAt && r.lastSuccessfulAt > r.startedAt)
      return false;
    const gaps = !!(r.counts.failures || r.counts.uncopied || r.unread.length);
    if (r.status === "complete")
      return (
        r.finishedAt &&
        r.lastSuccessfulAt === r.finishedAt &&
        r.counts.downloaded + r.counts.skipped + r.counts.markdown > 0 &&
        !gaps &&
        r.verification === "passed" &&
        r.manifestSha256
      );
    if (r.status === "partial")
      return (
        r.finishedAt &&
        r.manifestSha256 &&
        (r.verification === "failed" || (r.verification === "passed" && gaps))
      );
    if (r.manifestSha256 || r.unread.length || Object.values(r.counts).some(Boolean)) return false;
    if (r.status === "running") return !r.finishedAt && r.verification === "pending";
    return (
      r.finishedAt &&
      (r.verification === "skipped" || (r.status === "failed" && r.verification === "failed"))
    );
  }, "Invalid receipt transition");
export type Receipt = z.infer<typeof receiptSchema>;
const legacy = z
  .strictObject({
    schemaVersion: z.literal(1),
    producer: z.literal("ntulearn"),
    status: z.enum(["running", "complete", "partial", "failed"]),
    startedAt: stamp,
    finishedAt: stamp.nullable(),
    lastSuccessfulAt: stamp.nullable(),
    counts: counts.extend({
      newEditions: count.optional(),
      reusedFiles: count.optional(),
      unresolvedIdentity: count.optional(),
      publicationConflicts: count.optional(),
    }),
    unread: feeds,
  })
  .refine(
    (r) =>
      (r.status === "running" ? !r.finishedAt : r.finishedAt && r.finishedAt >= r.startedAt) &&
      (r.status === "complete"
        ? r.lastSuccessfulAt === r.finishedAt && !r.counts.failures && !r.unread.length
        : !r.lastSuccessfulAt || r.lastSuccessfulAt <= r.startedAt),
  );
const receipt = z.union([receiptSchema, legacy]);

export function pathKey(path: string) {
  return path.normalize("NFKC").toLowerCase();
}

export const relativePath = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) =>
      !/[\\\0]/.test(value) &&
      value
        .split("/")
        .every(
          (segment) =>
            !!segment && !segment.startsWith(".") && !/\.part-[a-f0-9-]{36}$/i.test(segment),
        ) &&
      ![
        "course.md",
        "sync status.json",
        "source manifest.json",
        "last synced.md",
        "last complete import.json",
        "legacy sync status.json",
        "recordings.html",
        "recordings.json",
        "recordings",
        "source editions",
      ].includes(pathKey(value.split("/")[0] ?? "")),
  );
export const entrySchema = z
  .strictObject({
    kind: z.enum(["page", "announcement", "attachment"]),
    sourceIdentity: digest,
    version: digest,
    sha256: digest,
    bytes: count,
    relativePath,
  })
  .refine((e) => e.kind !== "attachment" || e.version === e.sha256);
export type Entry = z.infer<typeof entrySchema>;
export const manifestSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    siteId: digest,
    attemptId: z.uuidv4(),
    entries: z.array(entrySchema),
  })
  .refine(
    (m) =>
      new Set(m.entries.map((e) => e.sourceIdentity)).size === m.entries.length &&
      new Set(m.entries.map((e) => pathKey(e.relativePath))).size === m.entries.length,
  );

export async function readReceipt(site: Site, now: string) {
  const bytes = await readBounded(join(site.destination, STATUS), 16 * 1024);
  if (!bytes) return null;
  const value = receipt.parse(JSON.parse(bytes.toString("utf8")));
  if (value.startedAt > now || (value.finishedAt && value.finishedAt > now))
    throw new Problem("Receipt is dated in the future. Check the clock.");
  if (value.schemaVersion === 2 && site.siteId !== value.siteId)
    throw new Problem("Different site at this destination. Repair the binding.");
  return { value, bytes };
}

export async function setReceipt(site: Site, value: Receipt) {
  await writeAtomic(
    join(site.destination, STATUS),
    JSON.stringify(receiptSchema.parse(value)) + "\n",
  );
}

export async function checkBytes(
  root: string,
  entry: Pick<Entry, "relativePath" | "bytes" | "sha256">,
) {
  const read = await inspectFile(await inside(root, entry.relativePath));
  if (!read || read.bytes !== entry.bytes || read.sha256 !== entry.sha256) {
    throw new Problem("File missing or changed. Preserve edits before retrying.");
  }
}

export async function checkCourseBinding(site: Site) {
  const course = await readBounded(join(site.destination, "Course.md"), 8 * 1024 * 1024);
  const ids = [
    ...(course?.toString("utf8") ?? "").matchAll(
      /^- Source: https:\/\/ntulearn\.ntu\.edu\.sg\/ultra\/courses\/([^/\s]+)\/outline$/gm,
    ),
  ];
  if (ids.length !== 1 || ids[0]?.[1] !== site.courseId)
    throw new Problem("Course.md is missing or bound to another site. Check the destination.");
}

export async function readSnapshot(site: Site, now: string, verifyBytes: boolean) {
  const first = await readReceipt(site, now);
  if (!first) return { status: "missing" as const };
  const r = first.value;
  if (r.schemaVersion === 1)
    return { status: "legacy" as const, lastSuccessfulAt: r.lastSuccessfulAt, bytes: first.bytes };
  if (r.manifestSha256) {
    const bytes = await readBounded(join(site.destination, MANIFEST), MAX_MANIFEST);
    if (!bytes || sha256(bytes) !== r.manifestSha256)
      throw new Problem("Manifest is missing or changed.");
    const m = manifestSchema.parse(JSON.parse(bytes.toString("utf8")));
    const attachments = m.entries.filter((e) => e.kind === "attachment").length;
    if (
      m.siteId !== site.siteId ||
      m.attemptId !== r.attemptId ||
      attachments !== r.counts.downloaded + r.counts.skipped ||
      m.entries.length !== attachments + r.counts.markdown
    )
      throw new Problem("Manifest does not match this import.");
    if (verifyBytes) {
      await checkCourseBinding(site);
      for (const entry of m.entries) await checkBytes(site.destination, entry);
    }
  }
  const last = await readBounded(join(site.destination, STATUS), 16 * 1024);
  if (!last?.equals(first.bytes)) throw new Problem("Import changed. Read it again.");
  return r;
}
