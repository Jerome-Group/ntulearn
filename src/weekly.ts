import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type Config, Problem, ready, type Site } from "./config.ts";
import { common, digest } from "./evidence.ts";
import { accessSchema, jobStatus, publishOverview, scheduled, siteStatus, slot } from "./jobs.ts";
import { meteredReader, type MeteredReader } from "./media/budget.ts";
import { acquire, type MediaResult } from "./media/acquire.ts";
import { libraryIndex, verifyPublished } from "./media/index.ts";
import { readReport } from "./media/library.ts";
import { CourseRefused, type CourseSnapshot } from "./ntulearn/client.ts";
import { SessionRequired } from "./ntulearn/session.ts";
import { Busy, locked, openForRun, scheduledCourses, withProfile } from "./run.ts";
import { inventory, outcome } from "./schedule.ts";
import { inside, publish, readBounded, sha256, writeAtomic } from "./sync/files.ts";
import { type Access, failedAccess, reason, weeklySources } from "./sync/import.ts";

const weeklySchema = z
  .strictObject({
    ...common,
    schemaVersion: z.literal(1),
    kind: z.literal("weekly"),
    status: jobStatus,
    sites: z.array(
      z
        .strictObject({
          siteId: digest,
          destinationSha256: digest,
          status: siteStatus,
          access: accessSchema.nullable(),
          recordingsSha256: digest.nullable(),
        })
        .refine(
          (row) =>
            !!row.recordingsSha256 === (row.status === "complete" || row.status === "partial"),
        )
        .refine((row) => {
          if (["pending", "disabled", "excluded"].includes(row.status)) return row.access === null;
          if (row.status === "refused") return row.access === "locked" || row.access === "refused";
          if (row.status === "failed") return row.access === "error" || row.access === "login";
          return row.access === "open" || row.access === "empty";
        }),
    ),
  })
  .refine((run) => {
    if (
      new Set(run.sites.map((r) => r.siteId)).size !== run.sites.length ||
      new Set(run.sites.map((r) => r.destinationSha256)).size !== run.sites.length
    )
      return false;
    if (run.status === "running") return run.finishedAt === null;
    if (!run.finishedAt || run.startedAt > run.finishedAt) return false;
    return (
      run.status === "failed" ||
      run.status === "skipped" ||
      (!run.sites.some((r) => r.status === "pending") && run.status === outcome(run.sites))
    );
  });
type Weekly = z.infer<typeof weeklySchema>;
type Result = {
  key: string;
  access: Access;
  media?: MediaResult;
  issue?: string;
  transfers?: { files: number; bytes: number };
};
type Campus = Awaited<ReturnType<typeof openForRun>>;

async function collect(
  library: string,
  site: Site,
  campus: Campus,
  snapshot: CourseSnapshot,
  folder: string,
  reader: MeteredReader | undefined,
  signal: AbortSignal,
) {
  const transfers = { files: 0, bytes: 0 };
  const intake = await weeklySources(
    site,
    {
      ...campus,
      readCourse: async () => snapshot,
      download: async (file) => {
        const data = await campus.download(file);
        transfers.files++;
        transfers.bytes += data.length;
        return data;
      },
    },
    signal,
  );
  const media = await acquire(library, site, campus, snapshot, intake, signal, reader);
  const path = await inside(site.destination, "recordings.json");
  const raw = await readBounded(path, 32 * 1024 * 1024);
  const report = await readReport(site);
  if (
    !raw ||
    !report ||
    report.status !== media.status ||
    media.ready !== (await verifyPublished(site, report)) ||
    !(await readBounded(path, 32 * 1024 * 1024))?.equals(raw)
  )
    throw new Problem("Recording evidence changed. Check the offering before retrying.");
  await publish(join(folder, site.siteId + ".json"), raw);
  return { media, transfers, recordingsSha256: sha256(raw) };
}

async function execute(config: Config, library: string, signal: AbortSignal) {
  const attemptId = randomUUID();
  const reader = meteredReader(config, "weekly", attemptId);
  const weekly = await inside(config.directory, "weekly");
  const folder = join(weekly, attemptId);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const file = join(weekly, "latest.json");
  const run: Weekly = {
    schemaVersion: 1,
    producer: "ntulearn",
    kind: "weekly",
    attemptId,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    status: "running",
    sites: inventory(config).sites.map((row, i) => ({
      ...row,
      status:
        row.status === "pending" && config.courses[i]!.visualLessons === false
          ? "disabled"
          : row.status,
      access: null,
      recordingsSha256: null,
    })),
  };
  const body = () => JSON.stringify(weeklySchema.parse(run)) + "\n";
  const results: Result[] = [];
  await writeAtomic(file, body());
  let issue: string | undefined;
  try {
    await withProfile(config, async () => {
      let campus: Campus | undefined;
      let read: Awaited<ReturnType<typeof scheduledCourses>> | undefined;
      let closing: Promise<void> | undefined;
      const close = () => (closing ??= campus?.close());
      const interrupt = () => void close()?.catch(() => {});
      signal.addEventListener("abort", interrupt, { once: true });
      try {
        for (const [i, row] of run.sites.entries()) {
          if (row.status !== "pending") continue;
          signal.throwIfAborted();
          const site = config.courses[i]!;
          try {
            if (!(await ready(config, site)))
              throw new Problem("Check the private recording destination and mount.");
            const result = await locked(site.destination, async () => {
              campus ??= await openForRun(config, signal);
              signal.throwIfAborted();
              read ??= await scheduledCourses(campus);
              const snapshot = await read(site.courseId);
              const prepared = await collect(
                library,
                site,
                campus,
                snapshot,
                folder,
                reader,
                signal,
              );
              row.access =
                snapshot.items.length || snapshot.announcements.length || prepared.media.listed
                  ? "open"
                  : "empty";
              return prepared;
            });
            row.status = result.media.status;
            row.recordingsSha256 = result.recordingsSha256;
            results.push({
              key: site.key,
              access: row.access!,
              media: result.media,
              transfers: result.transfers,
            });
          } catch (error) {
            row.status = error instanceof CourseRefused ? "refused" : "failed";
            row.access = failedAccess(error);
            results.push({ key: site.key, access: row.access, issue: reason(error) });
            if (error instanceof SessionRequired || (!campus && !(error instanceof Problem)))
              throw error;
          }
          await writeAtomic(file, body());
        }
      } finally {
        signal.removeEventListener("abort", interrupt);
        await close();
      }
    });
    signal.throwIfAborted();
    run.status = outcome(run.sites);
    if (results.some((result) => result.media)) await libraryIndex(config);
  } catch (error) {
    issue = reason(signal.reason ?? error);
    run.status = error instanceof Busy ? "skipped" : "failed";
  }
  run.finishedAt = new Date().toISOString();
  const final = body();
  await publish(join(folder, "details.json"), JSON.stringify({ attemptId, results, issue }) + "\n");
  await publish(join(folder, "run.json"), final);
  await writeAtomic(file, final);
  await publishOverview(config, "weekly", run, results);
  return { ok: run.status === "complete", attemptId, status: run.status, results, issue };
}

const weeklyTimeout = 3 * 60 * 60 * 1000;

async function progress(config: Config, run: Weekly, now: Date) {
  if (run.status !== "running") return run.status;
  if (now.getTime() - Date.parse(run.startedAt) >= weeklyTimeout) return "interrupted";
  try {
    return await locked(config.directory, async () => "interrupted");
  } catch (error) {
    if (error instanceof Busy) return "running";
    throw error;
  }
}

export async function weeklyStatus(config: Config, now = new Date()) {
  if (!config.courses.some((s) => s.enabled && s.visualLessons !== false))
    return { status: "disconnected", due: "off" };
  const bytes = await readBounded(
    await inside(config.directory, "weekly/latest.json"),
    1024 * 1024,
  );
  if (!bytes) return { status: "unrun", due: slot("weekly", now) };
  const run = weeklySchema.parse(JSON.parse(bytes.toString("utf8")));
  if (run.finishedAt) {
    const archived = await readBounded(
      await inside(config.directory, join("weekly", run.attemptId, "run.json")),
      1024 * 1024,
    );
    if (!archived?.equals(bytes)) throw new Problem("The weekly receipt and archive disagree.");
    for (const row of run.sites) {
      if (!row.recordingsSha256) continue;
      const pinned = await readBounded(
        await inside(config.directory, join("weekly", run.attemptId, row.siteId + ".json")),
        32 * 1024 * 1024,
      );
      if (!pinned || sha256(pinned) !== row.recordingsSha256)
        throw new Problem("Missing or changed weekly recording snapshot.");
      const report = JSON.parse(pinned.toString("utf8"));
      if (report.siteId !== row.siteId || report.status !== row.status)
        throw new Problem("Weekly recording coverage disagrees with its receipt.");
    }
  }
  const valid =
    run.sites.length === config.courses.length &&
    config.courses.every((site) => {
      const row = run.sites.find((item) => item.siteId === site.siteId);
      return (
        row?.destinationSha256 === site.destinationSha256 &&
        (row.status === "excluded") === !site.enabled &&
        (row.status === "disabled") === (site.enabled && site.visualLessons === false)
      );
    });
  const due = !valid
    ? "configuration-changed"
    : (run.finishedAt ?? run.startedAt) > now.toISOString()
      ? "future"
      : run.startedAt < slot("weekly", now)
        ? "missed"
        : await progress(config, run, now);
  const current = await readBounded(
    await inside(config.directory, "weekly/latest.json"),
    1024 * 1024,
  );
  if (!current?.equals(bytes)) throw new Problem("The weekly job changed. Check again.");
  return { ...run, due };
}

export async function runWeekly(config: Config, dueOnly = false) {
  if (!config.courses.some((s) => s.enabled && s.visualLessons !== false))
    return { ok: true, status: "disconnected", results: [], attemptId: null };
  const root = config.libraryRoot;
  if (!root) throw new Problem("Configure a private recording library first.");
  await mkdir(config.directory, { recursive: true, mode: 0o700 });
  return locked(config.directory, () =>
    locked(root, () =>
      scheduled(config, "weekly", dueOnly, () => {
        const signal = AbortSignal.timeout(weeklyTimeout);
        return execute(config, root, signal);
      }),
    ),
  );
}
