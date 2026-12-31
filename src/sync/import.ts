import { lstat } from "node:fs/promises";
import { extname, join } from "node:path";
import { missing, Problem, type Site } from "../config.ts";
import {
  checkBytes,
  checkCourseBinding,
  emptyCounts,
  type Entry,
  MANIFEST,
  manifestSchema,
  MAX_MANIFEST,
  pathKey,
  readReceipt,
  type Receipt,
  setReceipt,
} from "../evidence.ts";
import {
  CourseLocked,
  CourseRefused,
  type openClient,
  SessionRequired,
} from "../ntulearn/client.ts";
import { LaunchFailure } from "../ntulearn/session.ts";
import type { Attachment } from "../ntulearn/client.ts";
import { type Candidate, plan, prepare } from "./editions.ts";
import { readSite, type SiteReader, withTopicLinks } from "./expected.ts";
import { inside, publish, readBounded, sha256, writeAtomic } from "./files.ts";
import { HISTORY, hasRecordedSources, LEGACY_STATUS, priorManifest, remember } from "./history.ts";

export type Client = SiteReader & Pick<Awaited<ReturnType<typeof openClient>>, "download">;
type ImportScope = "manual" | "scheduled" | "scheduled-materials";
export type Access = "open" | "empty" | "locked" | "refused" | "login" | "error";

export function failedAccess(error: unknown): Access {
  if (error instanceof CourseLocked) return "locked";
  if (error instanceof CourseRefused) return "refused";
  return error instanceof SessionRequired ? "login" : "error";
}

export type SiteResult = {
  access: Access;
  deferredVideos?: number;
  key: string;
  status: Exclude<Receipt["status"], "running">;
  counts: Receipt["counts"];
  unread: Receipt["unread"];
  verification: Receipt["verification"];
  issues: string[];
  needsLogin?: boolean;
  uncopiedPaths?: string[];
};

export function reason(error: unknown) {
  if (error instanceof LaunchFailure)
    return "Check Chrome and the private profile before retrying.";
  if (error instanceof Error && "code" in error && error.code === "NTULEARN_BROWSER_CLEANUP")
    return "Chrome cleanup unconfirmed. Inspect the owned browser before retrying.";
  if (error instanceof SessionRequired)
    return "Session unavailable. Check npm run login. Interactive sign-in needs the account holder.";
  if (error instanceof CourseLocked)
    return "Course is locked. The next scheduled check will retry.";
  if (error instanceof CourseRefused)
    return "Access refused. Check site availability and enrollment.";
  if (error instanceof Problem) return error.message;
  if (error instanceof Error && "code" in error && error.code === "SYNC_FILE_CONFLICT")
    return "Different bytes at a source path. Preserve the local edit before retrying.";
  return "Import could not be confirmed. Check access, source history and storage before retrying.";
}

async function begin(site: Site, attemptId: string) {
  const startedAt = new Date().toISOString();
  const last = await readReceipt(site, startedAt);
  const previous = last?.value;
  const course = join(site.destination, "Course.md");
  if (
    previous?.schemaVersion === 1 ||
    (!previous &&
      ((await lstat(course).catch(missing)) ||
        (await lstat(join(site.destination, HISTORY)).catch(missing))))
  )
    await checkCourseBinding(site);
  const manifest = await priorManifest(
    site,
    previous?.schemaVersion === 2 ? previous : undefined,
    "before-import",
  );
  if (last && previous?.schemaVersion === 1) {
    await publish(await inside(site.destination, LEGACY_STATUS), last.bytes);
  }
  if (
    previous?.schemaVersion === 2 &&
    previous.status === "complete" &&
    manifest &&
    sha256(manifest) === previous.manifestSha256
  ) {
    await writeAtomic(
      await inside(site.destination, "Last complete import.json"),
      JSON.stringify({ receipt: previous, manifest: manifest.toString("utf8") }) + "\n",
    );
  }
  const running: Receipt = {
    schemaVersion: 2,
    producer: "ntulearn",
    siteId: site.siteId,
    attemptId,
    status: "running",
    startedAt,
    finishedAt: null,
    lastSuccessfulAt: previous?.lastSuccessfulAt ?? null,
    counts: emptyCounts(),
    unread: [],
    manifestSha256: null,
    verification: "pending",
  };
  await setReceipt(site, running);
  return running;
}

async function courseSummary(root: string, body: string) {
  const path = await inside(root, "Course.md");
  const current = await readBounded(path, 8 * 1024 * 1024);
  if (current?.equals(Buffer.from(body))) return;
  await publish(
    current ? await inside(root, "Course [revision " + sha256(body).slice(0, 24) + "].md") : path,
    body,
  );
}

const video = /\.(mp4|m4v|mov|mkv|webm|avi|wmv|flv)$/i;
function isVideoAttachment(file: { path: string; attachment: Attachment }) {
  return video.test(file.path) || /^video\//i.test(file.attachment.mimeType ?? "");
}

async function collect(
  site: Site,
  client: Client,
  scope: ImportScope | "weekly",
  signal?: AbortSignal,
) {
  const { files, unread, emptyListing } = await readSite(client, site.courseId);
  signal?.throwIfAborted();
  const root = site.destination;
  const issues: string[] = [];
  const counts = emptyCounts();
  const staged: Candidate[] = [];
  let needsLogin = false;
  const claimed = new Set<string>(),
    conflicts = new Set<string>();
  const uncopiedPaths: string[] = [];
  for (const file of files) {
    if (file.kind === "course") await courseSummary(root, file.content);
    if (file.kind === "uncopied") uncopiedPaths.push(file.path);
  }
  counts.uncopied = uncopiedPaths.length;
  await checkCourseBinding(site);
  const paths = new Map<Attachment, string>();
  let deferredVideos = 0;
  const pending = plan(files);
  const topic = (row: (typeof pending)[number]) =>
    Number(row.file.kind === "page" && !!row.file.topic);
  for (const { file, id, collides } of pending.sort((a, b) => topic(a) - topic(b))) {
    signal?.throwIfAborted();
    if (
      scope === "weekly" &&
      file.kind === "attachment" &&
      !isVideoAttachment(file) &&
      extname(file.path) &&
      !/\.(?:html?|xhtml|vtt|srt|txt)$/i.test(file.path)
    )
      continue;
    if (!id) {
      issues.push("Missing or duplicate source identity. Review the site.");
      continue;
    }
    if (scope === "scheduled-materials" && file.kind === "attachment" && isVideoAttachment(file)) {
      deferredVideos++;
      continue;
    }
    try {
      const item = await prepare(root, withTopicLinks(file, paths), id, collides, client.download);
      if (
        scope === "scheduled-materials" &&
        file.kind === "attachment" &&
        video.test(item.entry.relativePath)
      ) {
        if (item.record) {
          await checkBytes(root, item.entry);
          await remember(root, item.entry, item.record.originalPath, item.record.fingerprint);
        }
        deferredVideos++;
        continue;
      }
      if (file.kind === "attachment") paths.set(file.attachment, item.entry.relativePath);
      const key = pathKey(item.entry.relativePath);
      if (claimed.has(key)) conflicts.add(key);
      claimed.add(key);
      staged.push(item);
    } catch (error) {
      issues.push(id.slice(0, 12) + " · " + reason(error));
      if (error instanceof SessionRequired) {
        needsLogin = true;
        break;
      }
    }
  }

  let verification: "passed" | "failed" = "passed";
  const entries: Entry[] = [];
  for (const { entry, created, record } of staged) {
    signal?.throwIfAborted();
    if (conflicts.has(pathKey(entry.relativePath))) {
      issues.push("Multiple sources share a recorded placement.");
      continue;
    }
    try {
      await checkBytes(root, entry);
      if (record) await remember(root, entry, record.originalPath, record.fingerprint);
    } catch (error) {
      verification = "failed";
      issues.push(entry.sourceIdentity.slice(0, 12) + " · " + reason(error));
      continue;
    }
    entries.push(entry);
    if (entry.kind !== "attachment") counts.markdown++;
    else if (created) counts.downloaded++;
    else counts.skipped++;
  }
  return {
    entries,
    counts,
    verification,
    needsLogin,
    unread,
    uncopiedPaths,
    issues,
    deferredVideos,
    emptyListing,
  };
}

export async function weeklySources(site: Site, client: Client, signal?: AbortSignal) {
  const previous = (await readReceipt(site, new Date().toISOString()))?.value;
  await priorManifest(site, previous?.schemaVersion === 2 ? previous : undefined, "before-import");
  const result = await collect(site, client, "weekly", signal);
  if (result.needsLogin) throw new SessionRequired();
  if (result.verification !== "passed")
    throw new Problem("Check weekly source bytes before preparing recordings.");
  if (result.unread.length || result.counts.uncopied)
    result.issues.push("Some sources could not be checked for recordings.");
  return { entries: result.entries, issues: result.issues };
}

async function copy(
  site: Site,
  client: Client,
  running: Receipt,
  signal: AbortSignal | undefined,
  scope: ImportScope,
): Promise<SiteResult> {
  const root = site.destination;
  const {
    entries,
    counts,
    verification,
    needsLogin,
    unread,
    uncopiedPaths,
    issues,
    deferredVideos,
    emptyListing,
  } = await collect(site, client, scope, signal);
  const empty = !entries.length && !issues.length && !counts.uncopied && !unread.length;
  if (empty && deferredVideos)
    issues.push("Only video attachments are pending. Check the weekly run.");
  else if (empty) {
    if (scope === "manual" || !emptyListing)
      issues.push("No source material returned. Confirm site access and content before retrying.");
    else if (await hasRecordedSources(root))
      issues.push("Previously recorded source material is missing from the current listing.");
  }
  signal?.throwIfAborted();
  counts.failures = issues.length;
  const manifest = manifestSchema.parse({
    schemaVersion: 1,
    siteId: site.siteId,
    attemptId: running.attemptId,
    entries,
  });
  const body = Buffer.from(JSON.stringify(manifest) + "\n");
  if (body.length > MAX_MANIFEST) throw new Problem("Manifest too large. Review the site.");
  await writeAtomic(join(root, MANIFEST), body);
  const finishedAt = new Date().toISOString();
  const status = counts.failures || counts.uncopied || unread.length ? "partial" : "complete";
  await setReceipt(site, {
    ...running,
    status,
    counts,
    unread,
    finishedAt,
    verification,
    manifestSha256: sha256(body),
    lastSuccessfulAt: status === "complete" ? finishedAt : running.lastSuccessfulAt,
  });
  const emptyAccess = empty && !deferredVideos && (scope === "manual" || status === "complete");
  return {
    key: site.key,
    access: needsLogin ? "login" : emptyAccess ? "empty" : "open",
    ...(deferredVideos && { deferredVideos }),
    status,
    counts,
    unread,
    verification,
    issues: [...new Set(issues)],
    ...(needsLogin && { needsLogin }),
    ...(uncopiedPaths.length && { uncopiedPaths }),
  };
}

export async function importSite(
  site: Site,
  attemptId: string,
  client: Client,
  signal?: AbortSignal,
  scope: ImportScope = "manual",
): Promise<SiteResult> {
  const running = await begin(site, attemptId);
  try {
    return await copy(site, client, running, signal, scope);
  } catch (error) {
    const status = error instanceof CourseRefused ? "refused" : "failed";
    const verification = status === "refused" ? "skipped" : "failed";
    await setReceipt(site, {
      ...running,
      status,
      verification,
      finishedAt: new Date().toISOString(),
    });
    return {
      key: site.key,
      access: failedAccess(error),
      status,
      counts: emptyCounts(),
      verification,
      unread: [],
      issues: [reason(signal?.reason ?? error)],
      ...(error instanceof SessionRequired && { needsLogin: true }),
    };
  }
}
