import { join } from "node:path";
import { z } from "zod";
import { type Config, Problem, type Site, privateProfile, ready } from "./config.ts";
import { common, digest, readSnapshot } from "./evidence.ts";
import { readBounded, writeAtomic } from "./sync/files.ts";

const row = z.strictObject({
  siteId: digest,
  destinationSha256: digest,
  status: z.enum(["excluded", "pending", "complete", "partial", "failed", "refused"]),
});
type Row = z.infer<typeof row>;
export function outcome(sites: { status: Row["status"] | "disabled" }[]) {
  const expected = sites.filter((s) => s.status !== "excluded" && s.status !== "disabled");
  const complete = expected.filter((s) => s.status === "complete").length;
  if (!complete) return "failed";
  return complete === expected.length ? "complete" : "partial";
}

export const scheduleSchema = z
  .strictObject({
    ...common,
    attemptId: common.attemptId.nullable(),
    startedAt: common.startedAt.nullable(),
    status: z.enum(["unrun", "running", "complete", "partial", "failed", "skipped"]),
    sites: z.array(row),
  })
  .refine((s) => {
    if (
      new Set(s.sites.map((r) => r.siteId)).size !== s.sites.length ||
      new Set(s.sites.map((r) => r.destinationSha256)).size !== s.sites.length
    )
      return false;
    const waiting = s.sites.every(
      (site) => site.status === "pending" || site.status === "excluded",
    );
    if (s.status === "unrun") return !s.attemptId && !s.startedAt && !s.finishedAt && waiting;
    if (!s.attemptId || !s.startedAt) return false;
    if (s.status === "running") return s.finishedAt === null;
    if (!s.finishedAt || s.finishedAt < s.startedAt) return false;
    if (s.status === "skipped") return waiting;
    if (s.status === "failed") return true;
    return s.status === outcome(s.sites) && !s.sites.some((site) => site.status === "pending");
  });
export type Schedule = z.infer<typeof scheduleSchema>;

export function inventory(config: Config): Schedule {
  return {
    schemaVersion: 2,
    producer: "ntulearn",
    attemptId: null,
    startedAt: null,
    finishedAt: null,
    status: "unrun",
    sites: config.courses.map(({ siteId, destinationSha256, enabled }) => ({
      siteId,
      destinationSha256,
      status: enabled ? "pending" : "excluded",
    })),
  };
}

export async function setSchedule(config: Config, run: Schedule) {
  await writeAtomic(
    join(config.directory, "latest.json"),
    JSON.stringify(scheduleSchema.parse(run)) + "\n",
  );
}

function matches(config: Config, schedule: Schedule) {
  const rows = new Map(schedule.sites.map((s) => [s.siteId, s]));
  return (
    config.courses.length === rows.size &&
    config.courses.every((site) => {
      const result = rows.get(site.siteId);
      return (
        result?.destinationSha256 === site.destinationSha256 &&
        (result.status === "excluded") === !site.enabled
      );
    })
  );
}

const DAY = 86400000;
const GRACE = 30 * 60000;
export function morning(schedule: Schedule, now: Date) {
  const time = now.getTime();
  const offset = 3 * 3600000;
  const due = Math.floor((time + offset) / DAY) * DAY - offset;
  const started = schedule.startedAt ? Date.parse(schedule.startedAt) : 0;
  if (started > time || (schedule.finishedAt && Date.parse(schedule.finishedAt) > time))
    return "future";
  if (started < due) return time < due + GRACE ? "pending" : "missed";
  if (schedule.status === "running") return time - started >= GRACE ? "interrupted" : "running";
  if (schedule.status !== "complete") return schedule.status;
  return started >= due + GRACE ? "catch-up" : "complete";
}

export async function health(config: Config) {
  const profile = await privateProfile(config);
  const sites = await Promise.all(
    config.courses.map(async (site) => ({
      key: site.key,
      scheduled: site.enabled,
      status: (await ready(config, site)) ? "ready" : "unavailable",
    })),
  );
  return {
    profile,
    session: "unchecked",
    sites,
    ok: profile && sites.every((s) => s.status !== "unavailable"),
  };
}

async function observe(site: Site, run: Schedule, now: string) {
  if (!site.enabled) return { key: site.key, status: "excluded" };
  try {
    const receipt = await readSnapshot(site, now, false);
    const scheduled = run.sites.find((s) => s.siteId === site.siteId)?.status;
    if (
      "attemptId" in receipt &&
      (receipt.attemptId !== run.attemptId ||
        (receipt.status !== scheduled &&
          !(receipt.status === "running" && scheduled === "pending")) ||
        !run.startedAt ||
        receipt.startedAt < run.startedAt ||
        (run.finishedAt && receipt.finishedAt && receipt.finishedAt > run.finishedAt))
    )
      return { key: site.key, status: "different-attempt", scheduled, observed: receipt.status };
    return {
      key: site.key,
      scheduled,
      status: receipt.status,
      ...("lastSuccessfulAt" in receipt && { lastSuccessfulAt: receipt.lastSuccessfulAt }),
    };
  } catch {
    return { key: site.key, status: "invalid" };
  }
}

export async function status(config: Config, now = new Date()) {
  if (!config.courses.some((site) => site.enabled))
    return {
      ok: true,
      status: "disconnected",
      due: "off",
      attemptId: null,
      sites: config.courses.map(({ key }) => ({ key, status: "excluded" })),
    };
  const path = join(config.directory, "latest.json");
  const first = await readBounded(path, 1024 * 1024);
  const raw: unknown = first ? JSON.parse(first.toString("utf8")) : inventory(config);
  const legacy = z
    .strictObject({
      verdict: z.string(),
      timestamp: z.string(),
      runLog: z.string(),
      message: z.string().optional(),
    })
    .safeParse(raw).success;
  const run = legacy ? inventory(config) : scheduleSchema.parse(raw);
  const details = new Map<string, string>();
  if (run.finishedAt && run.attemptId) {
    const bytes = await readBounded(
      join(config.directory, "logs", run.attemptId + ".json"),
      8 * 1024 * 1024,
    );
    if (bytes) {
      const log = z
        .object({
          run: scheduleSchema,
          results: z.array(
            z.object({
              key: z.string(),
              access: z.enum(["open", "empty", "locked", "refused", "login", "error"]).optional(),
            }),
          ),
        })
        .parse(JSON.parse(bytes.toString("utf8")));
      if (JSON.stringify(log.run) !== JSON.stringify(run))
        throw new Problem("Schedule and attempt log disagree.");
      for (const row of log.results) if (row.access) details.set(row.key, row.access);
    }
  }
  const sites = [];
  for (const site of config.courses)
    sites.push({ ...(await observe(site, run, now.toISOString())), access: details.get(site.key) });
  const last = await readBounded(path, 1024 * 1024);
  if (first ? !last?.equals(first) : last !== null)
    throw new Problem("Watchdog changed while reading. Check again.");
  const due = matches(config, run) ? morning(run, now) : "configuration-changed";
  const ok =
    (due === "complete" || due === "catch-up") &&
    sites.every((s) => s.status === "complete" || s.status === "excluded");
  return {
    ok,
    due,
    attemptId: run.attemptId,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    status: legacy ? "legacy" : run.status,
    sites,
    byteCheck: "at import",
    ...(!ok && {
      action: legacy
        ? "Legacy schedule lacks site evidence. Check the configured job and roster."
        : "Inspect the current site results and run the watchdog after fixing the cause.",
    }),
  };
}
