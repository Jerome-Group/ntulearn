import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { type Config, Problem, ready, select, type Site } from "./config.ts";
import { common, emptyCounts, readSnapshot } from "./evidence.ts";
import { scheduled as scheduledJob, publishOverview } from "./jobs.ts";
import { meteredReader } from "./media/budget.ts";
import { acquire, type MediaResult, unavailable } from "./media/acquire.ts";
import { readReport } from "./media/library.ts";
import { verifyPublished } from "./media/index.ts";
import { CourseLocked, type CourseSnapshot, openClient } from "./ntulearn/client.ts";
import { LaunchFailure, SessionRequired } from "./ntulearn/session.ts";
import { inventory, outcome, type Schedule, setSchedule } from "./schedule.ts";
import { sha256, writeAtomic, readBounded } from "./sync/files.ts";
import { priorManifest } from "./sync/history.ts";
import { failedAccess, importSite, reason, type SiteResult } from "./sync/import.ts";

export class Busy extends Problem {
  constructor() {
    super("Another run owns the profile or destination. Retry when it finishes.");
  }
}

export async function locked<T>(directory: string, run: () => Promise<T>): Promise<T> {
  const handle = await open(
    directory,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    const mac = process.platform === "darwin";
    const result = spawnSync(
      mac ? "/usr/bin/lockf" : "flock",
      mac ? ["-s", "-t", "0", "3"] : ["-n", "-E", "75", "3"],
      { stdio: ["ignore", "ignore", "pipe", handle.fd], timeout: 5000 },
    );
    if (result.status === 75) throw new Busy();
    if (result.status !== 0)
      throw new Problem("Cannot lock the directory. Check lockf or flock and the filesystem.");
    return await run();
  } finally {
    await handle.close();
  }
}

export async function withProfile<T>(config: Config, run: () => Promise<T>) {
  await mkdir(config.profilePath, { recursive: true, mode: 0o700 });
  return locked(config.profilePath, run);
}

export async function openForRun(config: Config, signal?: AbortSignal) {
  try {
    return await openClient(config.profilePath);
  } catch (error) {
    if (!signal || !(error instanceof LaunchFailure)) throw error;
    await wait(1000, undefined, { signal });
    return openClient(config.profilePath);
  }
}

export async function scheduledCourses(client: Awaited<ReturnType<typeof openClient>>) {
  const closed = new Set<string>();
  try {
    for (const row of (await client.listMemberships()).courses) {
      if (row.available === false || /^(no|false)$/i.test(String(row.available)))
        closed.add(row.id);
    }
  } catch (error) {
    if (error instanceof SessionRequired) throw error;
  }
  return async (id: string) => {
    if (closed.has(id)) throw new CourseLocked();
    return client.readCourse(id);
  };
}

function failure(key: string, error: unknown): SiteResult {
  return {
    key,
    access: failedAccess(error),
    ...(error instanceof SessionRequired && { needsLogin: true }),
    status: "failed",
    counts: emptyCounts(),
    unread: [],
    verification: "skipped",
    issues: [reason(error)],
  };
}

type Outcome = SiteResult & {
  media?: MediaResult;
  mediaIssue?: string;
  mediaDigest?: string;
  resumed?: boolean;
  transfers?: { files: number; bytes: number };
};
const manual = "Manual import.json";

export async function progress(config: Config) {
  const bytes = await readBounded(join(config.directory, manual), 8 * 1024 * 1024);
  if (!bytes) return null;
  const report = JSON.parse(bytes.toString("utf8"));
  if (report.config !== config.configDigest) return { status: "configuration-changed" };
  return report;
}

async function interruptedBatch(config: Config) {
  const last = await progress(config);
  if (
    last?.key !== "all" ||
    !Array.isArray(last.results) ||
    last.results.length > config.courses.length ||
    !(
      (last.status === "running" && last.current) ||
      (last.status === "failed" && last.results.at(-1)?.needsLogin)
    ) ||
    !common.attemptId.safeParse(last.attemptId).success ||
    !common.startedAt.safeParse(last.startedAt).success ||
    last.startedAt > new Date().toISOString()
  )
    return;
  const rows = new Map<string, Outcome>();
  for (const [i, row] of last.results.entries()) {
    if (!row?.key || config.courses[i]?.key !== row.key) return;
    rows.set(row.key, row);
  }
  return { attemptId: String(last.attemptId), startedAt: String(last.startedAt), rows };
}

async function verifiedRow(site: Site, attemptId: string, row: Outcome | undefined) {
  if (
    row?.status !== "complete" ||
    !row.mediaDigest ||
    row.media?.status !== "complete" ||
    row.mediaIssue ||
    row.needsLogin ||
    row.verification !== "passed"
  )
    return;
  try {
    const receipt = await readSnapshot(site, new Date().toISOString(), true);
    if (
      !("attemptId" in receipt) ||
      receipt.attemptId !== attemptId ||
      receipt.verification !== "passed" ||
      receipt.status !== row.status ||
      JSON.stringify(receipt.counts) !== JSON.stringify(row.counts)
    )
      return;
    await priorManifest(site, receipt);
    const report = await readReport(site);
    if (
      !report ||
      row.mediaDigest !== sha256(JSON.stringify(report)) ||
      row.media.status !== report.status ||
      row.media.evidence !== join(site.destination, "recordings.json") ||
      row.media.ready !== (await verifyPublished(site, report))
    )
      return;
    return { ...row, resumed: true };
  } catch {
    return;
  }
}

async function execute(config: Config, key: string, signal?: AbortSignal, media = false) {
  const scheduled = !!signal;
  const selected = scheduled ? config.courses.filter((site) => site.enabled) : select(config, key);
  const resume = !scheduled && media && key === "all" ? await interruptedBatch(config) : undefined;
  const attemptId = resume?.attemptId ?? randomUUID();
  const run: Schedule = {
    ...inventory(config),
    attemptId,
    startedAt: resume?.startedAt ?? new Date().toISOString(),
    status: "running",
  };
  const results: Outcome[] = [];
  const reader = media ? meteredReader(config, "manual", attemptId) : undefined;
  const save = async (current: string | null) => {
    if (!scheduled && media)
      await writeAtomic(
        join(config.directory, manual),
        JSON.stringify({
          config: config.configDigest,
          key,
          attemptId,
          startedAt: run.startedAt,
          finishedAt: run.finishedAt,
          status: run.status,
          current,
          results,
          issue,
        }) + "\n",
      );
  };
  if (scheduled) await setSchedule(config, run);
  let issue: string | undefined;
  try {
    if (!selected.length) throw new Problem("No saved sites. Run a manual inventory first.");
    await withProfile(config, async () => {
      let client: Awaited<ReturnType<typeof openClient>> | undefined;
      let readCourse: Awaited<ReturnType<typeof scheduledCourses>> | undefined;
      let closing: Promise<void> | undefined;
      const close = () => (closing ??= client?.close());
      const interrupt = () => void close()?.catch(() => {});
      signal?.addEventListener("abort", interrupt, { once: true });
      try {
        for (const site of selected) {
          signal?.throwIfAborted();
          const row = run.sites.find((s) => s.siteId === site.siteId);
          if (!row) throw new Problem("Site is missing from this run.");
          let result: Outcome;
          await save(site.key);
          try {
            if (!(await ready(config, site)))
              throw new Problem(
                "Destination unavailable. Check driveMountPath and the mounted folders.",
              );
            await mkdir(site.destination, { recursive: true });
            result = await locked(site.destination, async () => {
              signal?.throwIfAborted();
              const saved = await verifiedRow(site, attemptId, resume?.rows.get(site.key));
              if (saved) return saved;
              client ??= await openForRun(config, signal);
              signal?.throwIfAborted();
              const campus = client;
              if (!scheduled && !media) return importSite(site, attemptId, campus, signal);
              const read = (readCourse ??= scheduled
                ? await scheduledCourses(campus)
                : campus.readCourse);
              let snapshot: CourseSnapshot | undefined;
              const transfers = { files: 0, bytes: 0 };
              const source: Outcome = await importSite(
                site,
                attemptId,
                {
                  ...campus,
                  readCourse: async (id) => (snapshot = await read(id)),
                  download: async (attachment) => {
                    const bytes = await campus.download(attachment);
                    transfers.files++;
                    transfers.bytes += bytes.length;
                    return bytes;
                  },
                },
                signal,
                scheduled ? (config.libraryRoot ? "scheduled-materials" : "scheduled") : "manual",
              );
              source.transfers = transfers;
              if (scheduled || !config.libraryRoot) return source;
              try {
                if (snapshot && source.verification === "passed" && !source.needsLogin) {
                  source.media = await acquire(
                    config.libraryRoot,
                    site,
                    campus,
                    snapshot,
                    attemptId,
                    signal,
                    reader,
                  );
                  source.mediaDigest = sha256(JSON.stringify(await readReport(site)));
                } else
                  source.media = await unavailable(
                    site,
                    source.issues[0] ? new Problem(source.issues[0]) : undefined,
                    source.status === "refused",
                  );
              } catch (error) {
                source.mediaIssue = reason(error);
                if (error instanceof SessionRequired) source.needsLogin = true;
                source.media = await unavailable(site, error).catch(() => undefined);
              }
              return source;
            });
          } catch (error) {
            if (!client && !(error instanceof Problem || error instanceof SessionRequired))
              throw error;
            result = failure(site.key, error);
          }
          results.push(result);
          row.status = result.status;
          if (scheduled) await setSchedule(config, run);
          if (result.needsLogin)
            throw new Problem(
              "Session expired. Check npm run login. Interactive sign-in needs the account holder.",
            );
        }
      } finally {
        signal?.removeEventListener("abort", interrupt);
        await close();
      }
    });
    signal?.throwIfAborted();
    run.status = outcome(
      run.sites.filter((r) => selected.some((site) => site.siteId === r.siteId)),
    );
    if (!scheduled && run.status === "failed" && results.some((r) => r.status === "partial"))
      run.status = "partial";
    if (
      run.status === "complete" &&
      results.some((r) => r.mediaIssue || (r.media && r.media.status !== "complete"))
    )
      run.status = "partial";
  } catch (error) {
    issue = reason(signal?.reason ?? error);
    run.status = error instanceof Busy ? "skipped" : "failed";
  }
  run.finishedAt = new Date().toISOString();
  await save(null);
  if (scheduled) {
    const logs = join(config.directory, "logs");
    await mkdir(logs, { recursive: true, mode: 0o700 });
    await writeAtomic(
      join(logs, attemptId + ".json"),
      JSON.stringify({ run, results, issue }) + "\n",
    );
    await setSchedule(config, run);
    await publishOverview(config, "daily", run, results);
  }
  return { ok: run.status === "complete", attemptId, status: run.status, results, issue };
}

export async function runImport(
  config: Config,
  scheduled: boolean,
  key = "all",
  media = false,
  dueOnly = false,
) {
  if (!scheduled) return execute(config, key, undefined, media);
  if (!config.courses.some((site) => site.enabled))
    return { ok: true, status: "disconnected", results: [], attemptId: null };
  await mkdir(config.directory, { recursive: true, mode: 0o700 });
  return locked(config.directory, async () => {
    const controller = new AbortController();
    const deadline = setTimeout(
      () =>
        controller.abort(
          new Problem("Watchdog timed out. Check storage and site access before retrying."),
        ),
      config.watchdogTimeoutMs,
    );
    try {
      const start = () =>
        scheduledJob(config, "daily", dueOnly, () => execute(config, "all", controller.signal));
      return await (config.libraryRoot ? locked(config.libraryRoot, start) : start());
    } finally {
      clearTimeout(deadline);
    }
  });
}
