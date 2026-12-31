import { constants } from "node:buffer";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type Config, Problem } from "../config.ts";
import { common, count, digest, stamp } from "../evidence.ts";
import { slot } from "../jobs.ts";
import { inside, readBounded, sha256, writeAtomic } from "../sync/files.ts";
import { usageSchema } from "./reader.ts";

const legacyLimits = z
  .strictObject({
    runCalls: z.int().nonnegative().max(1000),
    runTokens: z.int().nonnegative(),
    weekCalls: z.int().nonnegative().max(1000),
    weekTokens: z.int().nonnegative(),
  })
  .refine((b) => b.runCalls <= b.weekCalls && b.runTokens <= b.weekTokens);
const scopeSchema = z.enum(["weekly", "manual", "notes"]);
type Scope = z.infer<typeof scopeSchema>;
type Settings = Pick<Config, "directory" | "visualReader">;
const entry = z
  .strictObject({
    attemptId: common.attemptId,
    scope: scopeSchema,
    run: stamp,
    startedAt: stamp,
    batch: digest,
    model: z.string(),
    effort: z.enum(["low", "medium"]),
    frames: z.int().min(1).max(32),
    retry: z.boolean(),
    reservedTokens: count,
    state: z.enum(["pending", "failed", "accepted"]),
    elapsedMs: count.nullable(),
    usage: usageSchema.nullable(),
  })
  .refine(
    (e) =>
      (e.state === "pending") === (e.elapsedMs === null) &&
      (e.state !== "accepted" || e.usage !== null),
  );
type Entry = z.infer<typeof entry>;
const ledger = z.strictObject({
  schemaVersion: z.literal(1),
  producer: z.literal("ntulearn"),
  kind: z.literal("media"),
  week: z.iso.date(),
  limits: legacyLimits.nullable(),
  attempts: z.array(entry),
  attemptsSha256: digest,
  summary: z.unknown(),
});

export function budgetWeek(now: Date) {
  const local = new Date(now.getTime() + 8 * 3600000);
  local.setUTCDate(local.getUTCDate() - ((local.getUTCDay() + 6) % 7));
  return local.toISOString().slice(0, 10);
}

function totals(items: Entry[]) {
  const summary = {
    calls: items.length,
    unknown: 0,
    failures: 0,
    retries: 0,
    input: 0,
    output: 0,
    cachedInput: 0 as number | null,
    reasoning: 0 as number | null,
    reservedTokens: 0,
  };
  for (const item of items) {
    if (item.state === "failed") summary.failures++;
    if (item.retry) summary.retries++;
    const { usage } = item;
    if (!usage) {
      summary.unknown++;
      summary.reservedTokens += item.reservedTokens;
      continue;
    }
    summary.input += usage.input_tokens;
    summary.output += usage.output_tokens;
    summary.cachedInput =
      summary.cachedInput === null || usage.cached_input_tokens === undefined
        ? null
        : summary.cachedInput + usage.cached_input_tokens;
    summary.reasoning =
      summary.reasoning === null || usage.reasoning_output_tokens === undefined
        ? null
        : summary.reasoning + usage.reasoning_output_tokens;
  }
  return summary;
}

async function readUsage(directory: string, now: Date, week = budgetWeek(now)) {
  const file = await inside(directory, join("media-usage", week + ".json"));
  const raw = await readBounded(file, constants.MAX_STRING_LENGTH);
  let attempts: Entry[] = [];
  if (raw) {
    try {
      const record = ledger.parse(JSON.parse(raw.toString("utf8")));
      if (
        record.week !== week ||
        record.attempts.some(
          (a) => a.startedAt > now.toISOString() || budgetWeek(new Date(a.startedAt)) !== week,
        ) ||
        record.attemptsSha256 !== sha256(JSON.stringify(record.attempts)) ||
        JSON.stringify(totals(record.attempts)) !== JSON.stringify(record.summary)
      )
        throw new Error();
      attempts = record.attempts;
    } catch {
      throw new Problem(
        "Check the local media usage ledger before retrying. No reader call was started.",
      );
    }
  }
  async function save() {
    const data = {
      schemaVersion: 1,
      producer: "ntulearn",
      kind: "media",
      week,
      limits: null,
      attempts,
      attemptsSha256: sha256(JSON.stringify(attempts)),
      summary: totals(attempts),
    };
    await mkdir(await inside(directory, "media-usage"), { recursive: true, mode: 0o700 });
    await writeAtomic(file, JSON.stringify(data) + "\n");
  }
  return { week, attempts, save };
}

export async function mediaUsage(config: Settings, now = new Date()) {
  if (!config.visualReader) return null;
  const { week, attempts } = await readUsage(config.directory, now);
  return { week, limits: null, ...totals(attempts) };
}

export function meteredReader(
  config: Settings,
  scope: Scope,
  attemptId: string,
  clock = () => new Date(),
) {
  const reader = config.visualReader;
  if (!reader) return;
  const run = slot(scope === "weekly" ? "weekly" : "daily", clock());
  return {
    ...reader,
    async reserve(batch: string, effort: "low" | "medium", frames: number) {
      const now = clock();
      const { week, attempts, save } = await readUsage(config.directory, now);
      const started = budgetWeek(new Date(run));
      const seen = (e: Entry) => e.batch === batch;
      const retry =
        attempts.some(seen) ||
        (started !== week && (await readUsage(config.directory, now, started)).attempts.some(seen));
      if (scope === "notes" && attempts.some((e) => e.scope === "notes" && seen(e)))
        effort = reader.reviewEffort ?? effort;
      const attempt = entry.parse({
        attemptId,
        scope,
        run,
        startedAt: now.toISOString(),
        batch,
        model: reader.model,
        effort,
        frames,
        retry,
        reservedTokens: 0,
        state: "pending",
        elapsedMs: null,
        usage: null,
      });
      attempts.push(attempt);
      await save();
      const start = performance.now();
      return {
        effort,
        observe(usage: z.infer<typeof usageSchema>) {
          attempt.usage = usage;
        },
        async finish(ok: boolean) {
          attempt.elapsedMs = Math.round(performance.now() - start);
          attempt.state = ok ? "accepted" : "failed";
          entry.parse(attempt);
          await save();
        },
      };
    },
  };
}
export type MeteredReader = NonNullable<ReturnType<typeof meteredReader>>;
