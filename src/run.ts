import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { type Config, Problem, ready, select } from "./config.ts";
import { emptyCounts } from "./evidence.ts";
import { openClient } from "./ntulearn/client.ts";
import { LaunchFailure } from "./ntulearn/session.ts";
import { inventory, outcome, type Schedule, setSchedule } from "./schedule.ts";
import { writeAtomic } from "./sync/files.ts";
import { importSite, reason, type SiteResult } from "./sync/import.ts";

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

async function openForRun(config: Config, signal?: AbortSignal) {
  try {
    return await openClient(config.profilePath);
  } catch (error) {
    if (!signal || !(error instanceof LaunchFailure)) throw error;
    await wait(1000, undefined, { signal });
    return openClient(config.profilePath);
  }
}

function failure(key: string, error: unknown): SiteResult {
  return {
    key,
    status: "failed",
    counts: emptyCounts(),
    unread: [],
    verification: "skipped",
    issues: [reason(error)],
  };
}

async function execute(config: Config, key: string, signal?: AbortSignal) {
  const scheduled = !!signal;
  const selected = select(config, key);
  const attemptId = randomUUID();
  const run: Schedule = {
    ...inventory(config),
    attemptId,
    startedAt: new Date().toISOString(),
    status: "running",
  };
  const results: SiteResult[] = [];
  if (scheduled) await setSchedule(config, run);
  let issue: string | undefined;
  try {
    if (!selected.length) throw new Problem("No expected sites. Configure or enable a site.");
    await withProfile(config, async () => {
      let client: Awaited<ReturnType<typeof openClient>> | undefined;
      let closing: Promise<void> | undefined;
      const close = () => (closing ??= client?.close());
      const interrupt = () => void close()?.catch(() => {});
      signal?.addEventListener("abort", interrupt, { once: true });
      try {
        for (const site of selected) {
          signal?.throwIfAborted();
          const row = run.sites.find((s) => s.siteId === site.siteId);
          if (!row) throw new Problem("Site is missing from this run.");
          let result: SiteResult;
          try {
            if (!(await ready(config, site)))
              throw new Problem(
                "Destination unavailable. Check driveMountPath and the mounted folders.",
              );
            await mkdir(site.destination, { recursive: true });
            result = await locked(site.destination, async () => {
              signal?.throwIfAborted();
              client ??= await openForRun(config, signal);
              signal?.throwIfAborted();
              return importSite(site, attemptId, client, signal);
            });
          } catch (error) {
            if (!client && !(error instanceof Problem)) throw error;
            result = failure(site.key, error);
          }
          results.push(result);
          row.status = result.status;
          if (scheduled) await setSchedule(config, run);
          if (result.needsLogin)
            throw new Problem("Session expired. Owner must run npm run login.");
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
  } catch (error) {
    issue = reason(signal?.reason ?? error);
    run.status = error instanceof Busy ? "skipped" : "failed";
  }
  run.finishedAt = new Date().toISOString();
  if (scheduled) {
    const logs = join(config.directory, "logs");
    await mkdir(logs, { recursive: true, mode: 0o700 });
    await writeAtomic(
      join(logs, attemptId + ".json"),
      JSON.stringify({ run, results, issue }) + "\n",
    );
    await setSchedule(config, run);
  }
  return { ok: run.status === "complete", attemptId, status: run.status, results, issue };
}

export async function runImport(config: Config, scheduled: boolean, key = "all") {
  if (!scheduled) return execute(config, key);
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
      return await execute(config, "all", controller.signal);
    } finally {
      clearTimeout(deadline);
    }
  });
}
