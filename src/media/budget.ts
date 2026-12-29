import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type Config, mediaBudget, Problem } from "../config.ts";
import { common, count, digest, stamp } from "../evidence.ts";
import { slot } from "../jobs.ts";
import { inside, readBounded, sha256, writeAtomic } from "../sync/files.ts";
import { usageSchema } from "./reader.ts";

const defaults = { runCalls: 16, runTokens: 400000, weekCalls: 24, weekTokens: 600000 };
const reservation = 60000;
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
  limits: mediaBudget,
  attempts: z.array(entry).max(1000),
  attemptsSha256: digest,
  summary: z.unknown(),
});

export function budgetWeek(now: Date) {
  const local = new Date(now.getTime() + 8 * 3600000);
  local.setUTCDate(local.getUTCDate() - ((local.getUTCDay() + 6) % 7));
  return local.toISOString().slice(0, 10);
}

function totals(items: Entry[]) {
  const known = items.flatMap((e) => (e.usage ? [e.usage] : []));
  const subset = (field: "cached_input_tokens" | "reasoning_output_tokens") =>
    known.every((v) => v[field] !== undefined) ? known.reduce((n, v) => n + v[field]!, 0) : null;
  return {
    calls: items.length,
    unknown: items.length - known.length,
    failures: items.filter((e) => e.state === "failed").length,
    retries: items.filter((e) => e.retry).length,
    input: known.reduce((n, u) => n + u.input_tokens, 0),
    output: known.reduce((n, u) => n + u.output_tokens, 0),
    cachedInput: subset("cached_input_tokens"),
    reasoning: subset("reasoning_output_tokens"),
    reservedTokens: items.reduce((n, e) => n + (e.usage ? 0 : e.reservedTokens), 0),
  };
}

async function readUsage(config: Settings, now: Date, week = budgetWeek(now)) {
  const file = await inside(config.directory, join("media-usage", week + ".json"));
  const limits = config.visualReader?.budget ?? defaults;
  const raw = await readBounded(file, 2048 * 1024);
  const attempts: Entry[] = [];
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
      attempts.push(...record.attempts);
    } catch {
      throw new Problem(
        "Check the local media usage ledger before retrying. No reader call was started.",
      );
    }
  }
  async function save() {
    const validated = z.array(entry).max(1000).parse(attempts);
    const data = {
      schemaVersion: 1,
      producer: "ntulearn",
      kind: "media",
      week,
      limits,
      attempts: validated,
      attemptsSha256: sha256(JSON.stringify(validated)),
      summary: totals(validated),
    };
    await mkdir(await inside(config.directory, "media-usage"), { recursive: true, mode: 0o700 });
    await writeAtomic(file, JSON.stringify(data) + "\n");
  }
  return { week, limits, attempts, save };
}

export async function mediaUsage(config: Settings, now = new Date()) {
  if (!config.visualReader) return null;
  const { week, limits, attempts } = await readUsage(config, now);
  return { week, limits, ...totals(attempts) };
}

function full(items: Entry[], calls: number, tokens: number) {
  const usage = totals(items);
  return (
    usage.calls >= calls || usage.input + usage.output + usage.reservedTokens + reservation > tokens
  );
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
      const { week, limits, attempts, save } = await readUsage(config, now);
      const started = budgetWeek(new Date(run));
      const prior = started === week ? [] : (await readUsage(config, now, started)).attempts;
      const history = [...prior, ...attempts];
      const same = history.filter((item) => item.scope === scope && item.run === run);
      if (full(attempts, limits.weekCalls, limits.weekTokens))
        throw new Problem(
          "Deferred at batch " +
            batch.slice(0, 12) +
            ". Media weekly budget for " +
            week +
            " is full. Resume after Monday 00:00 Singapore.",
        );
      if (full(same, limits.runCalls, limits.runTokens))
        throw new Problem(
          "Deferred at batch " +
            batch.slice(0, 12) +
            ". Media run budget is full. Resume on the next " +
            scope +
            " slot.",
        );
      if (scope === "notes") {
        const notes = attempts.filter((item) => item.scope === "notes");
        if (same.some((item) => item.batch === batch))
          throw new Problem(
            "Deferred at batch " +
              batch.slice(0, 12) +
              ". Check the previous attempt. Resume after 05:00 Singapore.",
          );
        const priorBatch = notes.filter((item) => item.batch === batch);
        if (priorBatch.length >= 2 || full(notes, 8, 200000))
          throw new Problem(
            "Deferred at batch " +
              batch.slice(0, 12) +
              ". Notes allowance reached. Resume after Monday 00:00 Singapore.",
          );
        if (priorBatch.length) effort = reader.reviewEffort ?? effort;
      }
      const attempt: Entry = {
        attemptId,
        scope,
        run,
        startedAt: now.toISOString(),
        batch,
        model: reader.model,
        effort,
        frames,
        retry: history.some((e) => e.batch === batch),
        reservedTokens: reservation,
        state: "pending",
        elapsedMs: null,
        usage: null,
      };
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
          await save();
        },
      };
    },
  };
}
export type MeteredReader = NonNullable<ReturnType<typeof meteredReader>>;
