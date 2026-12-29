import { join } from "node:path";
import { z } from "zod";
import { type Config, Problem } from "./config.ts";
import { common, count, digest, stamp } from "./evidence.ts";
import { inside, readBounded, sha256, writeAtomic } from "./sync/files.ts";
import type { Access } from "./sync/import.ts";

const hour = 3600000;
const day = 24 * hour;
const kindSchema = z.enum(["daily", "weekly"]);
type Kind = z.infer<typeof kindSchema>;

export function slot(kind: Kind, now = new Date()) {
  const interval = kind === "daily" ? day : 7 * day;
  // The Unix epoch was a Thursday. Singapore has a fixed UTC+8 offset.
  const offset = kind === "daily" ? 21 * hour : 2 * day + 12 * hour;
  return new Date(
    Math.floor((now.getTime() - offset) / interval) * interval + offset,
  ).toISOString();
}

const claim = z.strictObject({
  schemaVersion: z.literal(1),
  kind: kindSchema,
  slot: stamp,
  roster: digest,
  attempts: z.int().min(1).max(2),
  settled: z.boolean(),
});

export async function scheduled<T extends { status: string }>(
  config: Config,
  kind: Kind,
  dueOnly: boolean,
  run: () => Promise<T>,
) {
  const current = await readBounded(config.configPath, 1024 * 1024);
  if (!current || sha256(current) !== config.configDigest)
    throw new Problem("Roster changed before startup. Check the current job configuration.");
  const file = join(config.directory, kind + "-slot.json");
  const due = slot(kind);
  const roster = sha256(
    JSON.stringify(
      config.courses
        .filter((s) => s.enabled)
        .map((s) => [
          s.siteId,
          s.destinationSha256,
          kind === "weekly" && s.visualLessons === false,
        ]),
    ),
  );
  const saved = await readBounded(file, 4096);
  const previous = saved ? claim.parse(JSON.parse(saved.toString("utf8"))) : null;
  if (previous && (previous.kind !== kind || previous.slot > due))
    throw new Problem("Check the job clock and previous attempt before starting.");
  const same = previous && previous.slot === due && previous.roster === roster ? previous : null;
  if (dueOnly && same && (same.settled || same.attempts >= 2)) {
    if (!same.settled)
      throw new Problem("Two attempts were interrupted. Check the job log before a manual retry.");
    return { ok: true, status: "not-due", slot: due, results: [], attemptId: null };
  }
  const save = (settled: boolean) =>
    writeAtomic(
      file,
      JSON.stringify({
        schemaVersion: 1,
        kind,
        slot: due,
        roster,
        attempts: dueOnly ? (same?.attempts ?? 0) + 1 : 1,
        settled,
      }) + "\n",
    );
  await save(false);
  const result = await run();
  if (result.status !== "skipped") await save(true);
  return result;
}

export const accessSchema = z.enum(["open", "empty", "locked", "refused", "login", "error"]);
export const jobStatus = z.enum(["running", "complete", "partial", "failed", "skipped"]);
export const siteStatus = z.enum([
  "excluded",
  "disabled",
  "pending",
  "complete",
  "partial",
  "failed",
  "refused",
]);
const siteFields = { siteId: digest, destinationSha256: digest, status: siteStatus };
export const overview = z.strictObject({
  ...common,
  schemaVersion: z.literal(1),
  kind: kindSchema,
  finishedAt: stamp,
  status: jobStatus,
  sites: z.array(
    z.strictObject({
      ...siteFields,
      access: accessSchema.nullable(),
      lastSuccessfulAt: stamp.nullable(),
      ready: count.nullable(),
      unresolved: count.nullable(),
    }),
  ),
});
type Observation = { key: string; access: Access; media?: { ready: number; unresolved: number } };
type Attempt = {
  attemptId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  status: string;
  sites: { siteId: string; destinationSha256: string; status: string }[];
};

export async function publishOverview(
  config: Config,
  kind: Kind,
  run: Attempt,
  results: Observation[],
) {
  const file = await inside(
    config.directory,
    kind === "daily" ? "daily-status.json" : "weekly/status.json",
  );
  const before = await readBounded(file, 1024 * 1024);
  const prior = before ? overview.safeParse(JSON.parse(before.toString("utf8"))).data : null;
  const sites = config.courses
    .filter((site) => site.enabled)
    .map((site) => {
      const row = run.sites.find((item) => item.siteId === site.siteId)!;
      const detail = results.find((item) => item.key === site.key);
      const last =
        prior?.kind === kind && run.startedAt && prior.finishedAt <= run.startedAt
          ? prior.sites.find(
              (item) =>
                item.siteId === site.siteId && item.destinationSha256 === site.destinationSha256,
            )?.lastSuccessfulAt
          : null;
      return {
        siteId: site.siteId,
        destinationSha256: site.destinationSha256,
        status: row.status,
        access: detail?.access ?? null,
        lastSuccessfulAt: row.status === "complete" ? run.finishedAt : (last ?? null),
        ready: detail?.media?.ready ?? null,
        unresolved: detail?.media?.unresolved ?? null,
      };
    });
  const data = overview.parse({
    schemaVersion: 1,
    producer: "ntulearn",
    kind,
    attemptId: run.attemptId,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    status: run.status,
    sites,
  });
  await writeAtomic(file, JSON.stringify(data) + "\n");
}
