import { lstat, mkdir, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { missing, Problem, type Site } from "../config.ts";
import {
  checkBytes,
  checkCourseBinding,
  count,
  digest,
  type Entry,
  legacyReceiptSchema,
  MANIFEST,
  MAX_MANIFEST,
  manifestSchema,
  type Receipt,
  receiptSchema,
  relativePath,
} from "../evidence.ts";
import { inside, publish, readBounded, sha256, writeAtomic } from "./files.ts";

export const HISTORY = "Source editions";
export const LEGACY_STATUS = "Legacy sync status.json";

export async function hasRecordedSources(root: string) {
  const editions = await readdir(await inside(root, HISTORY)).catch(missing);
  if (editions?.some((id) => digest.safeParse(id).success)) return true;

  const legacy = await readBounded(await inside(root, LEGACY_STATUS), 16 * 1024);
  if (!legacy) return false;
  const { counts } = legacyReceiptSchema.parse(JSON.parse(legacy.toString("utf8")));
  const legacyCourseSummaryCount = 1;
  return counts.downloaded + counts.skipped > 0 || counts.markdown > legacyCourseSummaryCount;
}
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

export async function history(
  root: string,
  id: string,
  options: { records?: Set<string>; resume?: boolean } = {},
) {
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
    const pending = name.endsWith(".pending");
    if (!body || name !== sha256(body) + (pending ? ".pending" : ".json"))
      throw new Problem("Source history damaged. Restore its original records.");
    const item = record.parse(JSON.parse(body.toString("utf8")));
    if (item.sourceIdentity !== id) throw new Problem("Source identity mismatch.");
    if (pending) {
      if (!options.resume) continue;
      const final = name.slice(0, 64) + ".json";
      const present = await lstat(await inside(root, item.relativePath)).catch(missing);
      if (present) {
        await checkBytes(root, item);
        await publish(join(path, final), body);
      }
      await unlink(file);
      if (!present || names.includes(final)) continue;
    }
    options.records?.add(name.slice(0, 64));
    const { schemaVersion, ...entry } = item;
    result.push({ ...entry, version: item.version ?? item.sha256 });
  }
  return result;
}

const previousImport = z.strictObject({ receipt: receiptSchema, manifest: z.string() });

function incomplete() {
  return new Problem(
    "Source inventory missing or changed. Restore the existing library before pulling again.",
  );
}

function checkedEntries(site: Site, bytes: Buffer | string, receipt?: Receipt) {
  const manifest = manifestSchema.parse(JSON.parse(bytes.toString()));
  if (manifest.siteId !== site.siteId)
    throw new Problem("Manifest belongs to another site. Check the destination.");
  if (
    receipt?.manifestSha256 &&
    (sha256(bytes) !== receipt.manifestSha256 || receipt.attemptId !== manifest.attemptId)
  )
    throw incomplete();
  return manifest.entries;
}

async function checkRecords(site: Site, entries: Entry[], preserve: boolean) {
  const root = site.destination;
  const required = new Map<string, Entry[]>();
  for (const item of entries) {
    const list = required.get(item.sourceIdentity) ?? [];
    list.push(item);
    required.set(item.sourceIdentity, list);
  }
  const files = new Set<string>();
  const names = await readdir(await inside(root, HISTORY)).catch(missing);
  for (const id of names ?? []) {
    if (id === "Icon\r" || id === ".DS_Store") continue;
    const editions = await history(root, id, { records: files });
    for (const entry of required.get(id) ?? []) {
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
    required.delete(id);
  }
  if (required.size) throw incomplete();
  const path = await inside(root, ".ntulearn-editions");
  const before = await readBounded(path, MAX_MANIFEST);
  const seal = (records: string[]) => sha256([site.siteId, ...records].join("\n"));
  if (before) {
    const [hash, ...recorded] = before.toString("utf8").split("\n");
    if (hash !== seal(recorded) || recorded.some((digest) => !files.has(digest)))
      throw incomplete();
  }
  if (preserve && files.size) {
    const all = [...files].sort();
    const body = Buffer.from([seal(all), ...all].join("\n"));
    if (body.length > MAX_MANIFEST)
      throw new Problem("Too many source records. Inspect the history.");
    if (!before?.equals(body)) await writeAtomic(path, body);
  }
}

export async function priorManifest(
  site: Site,
  receipt?: Receipt,
  mode: "inspect" | "before-import" = "inspect",
) {
  const root = site.destination;
  const bytes = await readBounded(await inside(root, MANIFEST), MAX_MANIFEST);
  const entries = bytes ? checkedEntries(site, bytes, receipt) : [];
  if (!(await lstat(join(root, ".ntulearn-site")).catch(missing))) return bytes;
  const saved = await readBounded(
    await inside(root, "Last complete import.json"),
    2 * MAX_MANIFEST + 65536,
  );
  if (!bytes && (receipt?.manifestSha256 || receipt?.lastSuccessfulAt || saved)) throw incomplete();
  if (saved) {
    const last = previousImport.parse(JSON.parse(saved.toString("utf8")));
    if (last.receipt.siteId !== site.siteId || last.receipt.status !== "complete")
      throw incomplete();
    for (const prior of checkedEntries(site, last.manifest, last.receipt)) entries.push(prior);
  }
  if (entries.length) await checkCourseBinding(site);
  await checkRecords(site, entries, mode === "before-import");
  return bytes;
}

export async function remember(
  root: string,
  entry: Entry,
  originalPath: string | null,
  fingerprint?: string,
  stage: "pending" | "verified" = "verified",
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
  const path = join(directory, sha256(body));
  const pending = path + ".pending";
  if (stage === "pending") {
    await publish(pending, body);
    return;
  }
  await publish(path + ".json", body);
  const draft = await readBounded(pending, 65536);
  if (draft?.equals(Buffer.from(body))) await unlink(pending);
}
