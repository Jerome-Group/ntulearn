import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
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
import { CourseRefused, type openClient, SessionRequired } from "../ntulearn/client.ts";
import { LaunchFailure } from "../ntulearn/session.ts";
import type { Attachment } from "../ntulearn/client.ts";
import { type Candidate, plan, prepare } from "./editions.ts";
import { readSite, type SiteReader, withTopicLinks } from "./expected.ts";
import { inside, publish, readBounded, sha256, writeAtomic } from "./files.ts";
import { HISTORY, remember } from "./history.ts";

export type Client = SiteReader & Pick<Awaited<ReturnType<typeof openClient>>, "download">;
export type SiteResult = {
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
  const manifest = await readBounded(join(site.destination, MANIFEST), MAX_MANIFEST);
  if (
    manifest &&
    manifestSchema.parse(JSON.parse(manifest.toString("utf8"))).siteId !== site.siteId
  )
    throw new Problem("Manifest belongs to another site. Check the destination.");
  if (last && previous?.schemaVersion === 1) {
    await publish(await inside(site.destination, "Legacy sync status.json"), last.bytes);
  }
  if (
    previous?.schemaVersion === 2 &&
    (previous.lastSuccessfulAt ||
      previous.counts.downloaded + previous.counts.skipped + previous.counts.markdown > 0) &&
    (await lstat(join(site.destination, ".ntulearn-site")).catch(missing))
  ) {
    await checkCourseBinding(site);
    const names = await readdir(await inside(site.destination, HISTORY)).catch(missing);
    if (!manifest || !names?.some((name) => /^[a-f0-9]{64}$/.test(name)))
      throw new Problem(
        "Source inventory missing. Restore the existing library before pulling again.",
      );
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

async function copy(
  site: Site,
  client: Client,
  running: Receipt,
  signal?: AbortSignal,
): Promise<SiteResult> {
  const { files, unread } = await readSite(client, site.courseId);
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
  const pending = plan(files);
  const topic = (row: (typeof pending)[number]) =>
    Number(row.file.kind === "page" && !!row.file.topic);
  for (const { file, id, collides } of pending.sort((a, b) => topic(a) - topic(b))) {
    signal?.throwIfAborted();
    if (!id) {
      issues.push("Missing or duplicate source identity. Review the site.");
      continue;
    }
    try {
      const item = await prepare(root, withTopicLinks(file, paths), id, collides, client.download);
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
  if (!entries.length && !issues.length && !counts.uncopied && !unread.length)
    issues.push("No source material returned. Confirm site access and content before retrying.");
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
  return {
    key: site.key,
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
): Promise<SiteResult> {
  const running = await begin(site, attemptId);
  try {
    return await copy(site, client, running, signal);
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
      status,
      counts: emptyCounts(),
      verification,
      unread: [],
      issues: [reason(signal?.reason ?? error)],
      ...(error instanceof SessionRequired && { needsLogin: true }),
    };
  }
}
