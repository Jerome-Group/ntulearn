import { lstat, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { missing, Problem, type Site } from "../config.ts";
import {
  checkCourseBinding,
  count,
  digest,
  type Entry,
  MANIFEST,
  MAX_MANIFEST,
  manifestSchema,
  type Receipt,
  relativePath,
} from "../evidence.ts";
import { inside, publish, readBounded, sha256 } from "./files.ts";

export const HISTORY = "Source editions";
const base = {
  sourceIdentity: digest,
  originalPath: relativePath.nullable(),
  relativePath,
  bytes: count,
  sha256: digest,
};
const record = z.union([
  z.strictObject({
    ...base,
    schemaVersion: z.literal(1),
    kind: z.enum(["page", "announcement"]),
    version: digest,
  }),
  z.strictObject({
    ...base,
    schemaVersion: z.literal(1),
    kind: z.literal("attachment"),
    version: z.null(),
  }),
  z
    .strictObject({
      ...base,
      schemaVersion: z.literal(2),
      kind: z.literal("attachment"),
      version: digest,
      fingerprint: digest,
    })
    .refine((value) => value.version === value.sha256),
]);
export type Edition = Entry & { originalPath: string | null; fingerprint?: string };

export async function history(root: string, id: string) {
  const path = await inside(root, join(HISTORY, digest.parse(id)));
  const names = (await readdir(path).catch(missing)) ?? [];
  if (names.length > 2048) throw new Problem("Too many source editions. Inspect the history.");
  const result: Edition[] = [];
  for (const name of names.sort()) {
    if (/^(?:\.ntulearn|[a-f0-9]{64}\.json)(?:\.part-[a-f0-9-]{36}){1,2}$/.test(name)) continue;
    const file = join(path, name);
    if (name === "Icon\r" || name === ".DS_Store") {
      const metadata = await readBounded(file, name === "Icon\r" ? 0 : 1024 * 1024);
      if (
        metadata &&
        (name === "Icon\r" || metadata.subarray(0, 8).toString("hex") === "0000000142756431")
      )
        continue;
      throw new Problem("Unrecognized metadata in the source history.");
    }
    const body = await readBounded(file, 65536);
    if (!body || name !== sha256(body) + ".json")
      throw new Problem("Source history damaged. Restore its original records.");
    const item = record.parse(JSON.parse(body.toString("utf8")));
    if (item.sourceIdentity !== id) throw new Problem("Source identity mismatch.");
    const { schemaVersion, ...entry } = item;
    result.push({ ...entry, version: item.version ?? item.sha256 });
  }
  return result;
}

export async function priorManifest(site: Site, receipt?: Receipt) {
  const root = site.destination;
  const bytes = await readBounded(await inside(root, MANIFEST), MAX_MANIFEST);
  const manifest = bytes && manifestSchema.parse(JSON.parse(bytes.toString("utf8")));
  if (manifest && manifest.siteId !== site.siteId)
    throw new Problem("Manifest belongs to another site. Check the destination.");
  if (!(await lstat(join(root, ".ntulearn-site")).catch(missing))) return bytes;
  const incomplete = () =>
    new Problem(
      "Source inventory missing or changed. Restore the existing library before pulling again.",
    );
  if (!manifest) {
    if (
      receipt?.manifestSha256 ||
      receipt?.lastSuccessfulAt ||
      (await lstat(join(root, "Last complete import.json")).catch(missing))
    )
      throw incomplete();
    return null;
  }
  if (
    receipt?.manifestSha256 &&
    (sha256(bytes) !== receipt.manifestSha256 || receipt.attemptId !== manifest.attemptId)
  )
    throw incomplete();
  if (manifest.entries.length) await checkCourseBinding(site);
  for (const entry of manifest.entries) {
    const editions = await history(root, entry.sourceIdentity);
    if (
      !editions.some(
        (e) =>
          e.kind === entry.kind &&
          e.version === entry.version &&
          e.relativePath === entry.relativePath &&
          e.bytes === entry.bytes &&
          e.sha256 === entry.sha256,
      )
    )
      throw incomplete();
  }
  return bytes;
}

export async function remember(
  root: string,
  entry: Entry,
  originalPath: string | null,
  fingerprint?: string,
) {
  const value = record.parse({
    schemaVersion: entry.kind === "attachment" ? 2 : 1,
    ...entry,
    originalPath,
    ...(fingerprint && { fingerprint }),
  });
  const body = JSON.stringify(value) + "\n";
  const directory = await inside(root, join(HISTORY, entry.sourceIdentity));
  await mkdir(directory, { recursive: true });
  await publish(join(directory, sha256(body) + ".json"), body);
}
