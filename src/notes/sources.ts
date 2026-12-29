import { lstat } from "node:fs/promises";
import { relative } from "node:path";
import { z } from "zod";
import { type Config, Problem, type Site } from "../config.ts";
import { digest } from "../evidence.ts";
import { inside, readBounded, sha256 } from "../sync/files.ts";

const source = z
  .strictObject({
    siteId: digest,
    target: z.string().regex(/^[^/\\]+\/[^/\\]+$/),
    path: z
      .string()
      .max(4096)
      .regex(/^10 Learning Materials\/10 Lecture Materials\/.+\.pdf$/i),
    sha256: digest,
    edition: digest,
    role: z.enum(["lecture", "annotation", "revision"]),
    week: z.int().min(1).max(13).nullable(),
    topic: z.string().max(1024).nullable(),
    relatedEdition: digest.nullable(),
  })
  .refine((row) => (row.role === "lecture") === (row.relatedEdition === null));
export type Source = z.infer<typeof source>;
const feed = z.strictObject({
  schemaVersion: z.literal(1),
  producer: z.literal("academic-os"),
  kind: z.literal("lecture-sources"),
  sources: z.array(z.unknown()).max(2048),
});

export function selected(config: Config, site: Site) {
  return (
    site.enabled &&
    site.visualLessons !== false &&
    !!site.module &&
    config.lectureSources?.siteIds.includes(site.siteId) === true
  );
}

async function confined(config: Config, path: string) {
  const root = config.driveMountPath!;
  if ((await inside(root, relative(root, path))) !== path)
    throw new Problem("Keep registered files on the configured volume.");
  return path;
}

export async function feedBytes(config: Config) {
  return readBounded(await confined(config, config.lectureSources!.feed), 4 * 1024 * 1024);
}

export function registrations(config: Config, bytes: Buffer) {
  const raw = feed.parse(JSON.parse(bytes.toString("utf8")));
  const valid = new Map<string, Source>(),
    duplicates = new Set<string>();
  let invalid = 0;
  for (const value of raw.sources) {
    const row = source.safeParse(value).data;
    if (
      !row ||
      !config.courses.some(
        (s) => selected(config, s) && s.siteId === row.siteId && s.module === row.target,
      )
    ) {
      invalid++;
      continue;
    }
    if (valid.has(row.edition)) duplicates.add(row.edition);
    valid.set(row.edition, row);
  }
  function rooted(row: Source) {
    const seen = new Set<string>();
    for (;;) {
      if (duplicates.has(row.edition) || seen.has(row.edition)) return false;
      if (!row.relatedEdition) return true;
      seen.add(row.edition);
      const previous = valid.get(row.relatedEdition);
      if (!previous || previous.siteId !== row.siteId || previous.target !== row.target)
        return false;
      row = previous;
    }
  }
  const rows = Array.from(valid.values()).filter(rooted);
  return { rows, invalid: invalid + valid.size - rows.length };
}

export async function fingerprint(path: string) {
  const s = await lstat(path, { bigint: true });
  if (!s.isFile()) throw new Problem("Restore a regular file for comparison.");
  return sha256([path, s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join("\0"));
}

export async function registeredFile(config: Config, row: Source) {
  const root = await confined(config, config.lectureSources!.modulesRoot);
  const path = await inside(root, row.target + "/" + row.path);
  const stamp = await fingerprint(path);
  return { path, stamp };
}

export async function readPdf(path: string, hash: string) {
  const data = await readBounded(path, 96 * 1024 * 1024);
  if (!data || sha256(data) !== hash || !data.subarray(0, 1024).includes("%PDF-"))
    throw new Problem("Restore the exact PDF registered in the source feed.");
  return data;
}
