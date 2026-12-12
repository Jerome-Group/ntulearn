import { lstat, mkdir, readdir } from "node:fs/promises";
import { basename, dirname, extname, join, relative } from "node:path";
import { missing, Problem } from "../config.ts";
import { entrySchema, type Entry, pathKey, relativePath } from "../evidence.ts";
import type { Attachment } from "../ntulearn/client.ts";
import type { Expected } from "./expected.ts";
import { inside, publish, sha256 } from "./files.ts";
import { type Edition, history, remember } from "./history.ts";

type Source = Extract<Expected, { id: string } | { itemId: string }>;
type FileSource = Extract<Source, { kind: "attachment" }>;
type Download = (attachment: Attachment) => Promise<Buffer>;
export type Candidate = {
  entry: Entry;
  created: boolean;
  record?: { originalPath: string | null; fingerprint?: string };
};

export function pageIdentity(id: string, kind: "page" | "announcement" = "page") {
  return sha256(JSON.stringify([kind, id]));
}
function sourceIdentity(file: Source) {
  if (file.kind !== "attachment") return pageIdentity(file.id, file.kind);
  const a = file.attachment;
  let id = a.id?.trim() || a.fileId?.trim();
  if (!id) {
    const url = new URL(a.resourceUrl, "https://ntulearn.ntu.edu.sg");
    const xid = url.pathname.match(/xid-[A-Za-z0-9_]+/i)?.[0]?.toLowerCase();
    if (xid) id = "xid:" + xid;
    else if (
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password &&
      url.pathname !== "/" &&
      !/\/(?:ks|session|token)\//i.test(url.pathname)
    )
      id = "path:" + url.origin + url.pathname;
  }
  return id ? sha256(JSON.stringify(["attachment", file.itemId, id])) : null;
}

export function plan(files: Expected[]) {
  const ids = new Set<string>(),
    duplicates = new Set<string>(),
    names = new Set<string>(),
    shared = new Set<string>();
  const rows = [];
  for (const file of files) {
    const key = pathKey(file.path);
    if (names.has(key)) shared.add(key);
    names.add(key);
    if (!("id" in file || "itemId" in file)) continue;
    const id = sourceIdentity(file);
    if (id && ids.has(id)) duplicates.add(id);
    if (id) ids.add(id);
    rows.push({ file, id, key });
  }
  return rows.map(({ file, id, key }) => ({
    file,
    id: id && !duplicates.has(id) ? id : null,
    collides: shared.has(key),
  }));
}

function fingerprint(file: FileSource) {
  const { fileSize, resourceUrl } = file.attachment;
  const volatile = /[?#]|\/(?:ks|%6bs|k%73|%6b%73|session|token)\//i.test(resourceUrl);
  const dated =
    typeof file.modifiedDate === "number"
      ? file.modifiedDate > 0
      : !!file.modifiedDate && Number.isFinite(Date.parse(file.modifiedDate));
  return {
    hash: sha256(
      JSON.stringify([file.modifiedDate ?? null, fileSize ?? null, volatile ? null : resourceUrl]),
    ),
    reusable: dated && !volatile,
  };
}

function suffixed(path: string, id: string, version: string) {
  const extension = extname(path);
  const suffix = " [source " + id + " revision " + version.slice(0, 24) + "]" + extension;
  let stem = "";
  for (const char of basename(path, extension)) {
    if (Buffer.byteLength(stem + char + suffix) > 200) break;
    stem += char;
  }
  if (!stem) throw new Problem("Source filename too long.");
  return join(dirname(path), stem + suffix);
}

async function regular(root: string, path: string) {
  const info = await lstat(await inside(root, path)).catch(missing);
  if (info && !info.isFile()) throw new Problem("Occupied source path. Preserve the occupant.");
  return !!info;
}

async function recorded(root: string, records: Edition[]) {
  if (new Set(records.map((r) => JSON.stringify([r.sha256, r.bytes, r.originalPath]))).size > 1)
    throw new Problem("Conflicting source records. Preserve all copies.");
  const paths = new Map(records.map((r) => [r.relativePath, r]));
  if (paths.size <= 1) return records[0];
  const present = [];
  for (const [path, entry] of paths) if (await regular(root, path)) present.push(entry);
  if (present.length !== 1)
    throw new Problem("Ambiguous recorded paths. Review the original placements.");
  return present[0];
}

async function legacyPath(root: string, path: string) {
  let directory = "";
  for (const segment of path.split("/")) {
    const parent = directory ? await inside(root, directory) : root;
    const names = await readdir(parent).catch(missing);
    if (!names) return null;
    const plain = (s: string) => pathKey(s).replace(/^\d+ /, "");
    const candidates = names.filter((name) => plain(name) === plain(segment));
    if (!candidates.length) return null;
    if (candidates.length !== 1) throw new Problem("Ambiguous numbered placements.");
    directory = join(directory, candidates[0] ?? segment);
  }
  return (await regular(root, directory)) ? directory : null;
}

async function reuse(
  root: string,
  edition: Edition | undefined,
  mark?: string,
): Promise<Candidate | undefined> {
  if (!edition) return;
  const { sourceIdentity, kind, bytes, sha256, version, originalPath } = edition;
  const path = (await regular(root, edition.relativePath))
    ? edition.relativePath
    : await legacyPath(root, edition.relativePath);
  if (!path) return;
  const moved = path !== edition.relativePath;
  return {
    entry: { sourceIdentity, relativePath: relativePath.parse(path), kind, bytes, sha256, version },
    created: false,
    ...((moved || mark !== edition.fingerprint) && { record: { originalPath, fingerprint: mark } }),
  };
}

function restoreLegacyMarkdown(body: Buffer, prior: Edition) {
  const link =
    prior.originalPath &&
    relative(dirname(prior.relativePath), prior.originalPath)
      .split("/")
      .map(encodeURIComponent)
      .join("/");
  const note = link
    ? "[Retained original placement](<" +
      link +
      ">); its ownership may be unproven, and its bytes and annotations are retained."
    : "No original file was recorded at the legacy placement.";
  const formatted = Buffer.concat([body, Buffer.from("\n---\n\nSource edition. " + note + "\n")]);
  if (sha256(formatted) !== prior.sha256 || formatted.length !== prior.bytes)
    throw new Problem("Missing edition cannot be reconstructed. Restore the original bytes.");
  return formatted;
}

function attachmentSuffix(body: Buffer) {
  if (body.subarray(0, 5).equals(Buffer.from("%PDF-"))) return ".pdf";
  if (body.length < 20 || body.toString("latin1", 4, 8) !== "ftyp") return "";
  const size = body.readUInt32BE(0);
  if (size < 20 || size > Math.min(body.length, 4096) || size % 4 !== 0) return "";
  let mp4 = false;
  let video = false;
  for (let offset = 8; offset < size; offset += 4) {
    if (offset === 12) continue;
    const brand = body.toString("latin1", offset, offset + 4);
    mp4 ||= /^(?:isom|iso[2-9]|mp4[12])$/.test(brand);
    video ||= /^(?:avc1|av01|hvc1|hev1)$/.test(brand);
    if (mp4 && video) return ".mp4";
  }
  return "";
}

export async function prepare(
  root: string,
  file: Source,
  id: string,
  collides: boolean,
  download: Download,
): Promise<Candidate> {
  await inside(root, relativePath.parse(file.path));
  const past = await history(root, id, { resume: true });
  if (past.some((r) => r.kind !== file.kind)) throw new Problem("Conflicting source kind.");
  const stamp = file.kind === "attachment" ? fingerprint(file) : undefined;
  const mark = stamp?.hash;
  const known = stamp?.reusable
    ? await recorded(
        root,
        past.filter((r) => r.fingerprint === mark),
      )
    : undefined;
  const existing = await reuse(root, known, mark);
  if (existing) return existing;

  const original = past[0]?.originalPath ?? null;
  const held = !past.length && !collides ? await legacyPath(root, file.path) : null;
  let body =
    file.kind === "attachment" ? await download(file.attachment) : Buffer.from(file.content);
  const version = sha256(body);
  if (known && version !== known.sha256)
    throw new Problem("Missing edition cannot be restored with changed bytes.");
  const prior = await recorded(
    root,
    past.filter((r) => r.version === version),
  );
  const same = await reuse(root, prior, mark);
  if (same) return same;
  const suffix = file.kind === "attachment" && !extname(file.path) ? attachmentSuffix(body) : "";
  const requested = file.path + suffix;
  const path =
    prior?.relativePath ??
    (past.length || collides || held ? suffixed(requested, id, version) : requested);
  if (prior && prior.sha256 !== version && file.kind !== "attachment")
    body = restoreLegacyMarkdown(body, prior);
  if (prior && prior.bytes !== body.length) throw new Problem("Conflicting historical byte count.");
  const entry = entrySchema.parse({
    kind: file.kind,
    sourceIdentity: id,
    version,
    sha256: prior?.sha256 ?? version,
    bytes: body.length,
    relativePath: path,
  });
  const target = await inside(root, path);
  await mkdir(dirname(target), { recursive: true });
  const originalPath = past.length ? original : held || collides ? null : file.path;
  await remember(root, entry, originalPath, mark, "pending");
  const created = await publish(target, body);
  return { entry, created, record: { originalPath, fingerprint: mark } };
}
