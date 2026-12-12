import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { missing, Problem } from "../config.ts";
import { count, digest, type Entry, relativePath } from "../evidence.ts";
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
