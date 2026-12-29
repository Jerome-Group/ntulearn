import { join } from "node:path";
import { z } from "zod";
import { type Config } from "../config.ts";
import { selected } from "./sources.ts";
import { count, digest } from "../evidence.ts";
import { inside, readBounded, writeAtomic } from "../sync/files.ts";

export const check = z
  .strictObject({
    siteId: digest,
    target: z.string(),
    videoSha256: digest,
    lessonPath: z.string(),
    lessonSha256: digest,
    textSha256: digest,
    sourceEdition: digest,
    sourceSha256: digest,
    reviewPath: z.string(),
    reviewSha256: digest,
    pages: z.array(z.int().min(1).max(256)).min(1).max(5),
  })
  .refine(
    (c) =>
      c.lessonPath === "Recordings/" + c.videoSha256 + "/Lesson.md" &&
      c.reviewPath === "Recordings/" + c.videoSha256 + "/Notes/" + c.reviewSha256 + ".md",
  );
export type Check = z.infer<typeof check>;
export const index = z.strictObject({
  schemaVersion: z.literal(1),
  producer: z.literal("ntulearn"),
  kind: z.literal("lecture-checks"),
  sourcesSha256: digest,
  checks: z.array(check),
});
export const summary = z.strictObject({
  ok: z.boolean(),
  status: z.enum(["attention", "waiting", "complete", "disconnected"]),
  sourcesSha256: digest.nullable(),
  registered: count,
  waiting: count,
  unmatched: count,
  noChange: count,
  suggested: count,
  issues: z.array(z.string()),
});
export type Summary = z.infer<typeof summary>;

const limit = 8 * 1024 * 1024;
async function read(config: Config, name: string) {
  const raw = await readBounded(await inside(config.directory, join("note-checks", name)), limit);
  return raw ? JSON.parse(raw.toString("utf8")) : null;
}
export async function noteStatus(config: Config) {
  if (!config.courses.some((s) => selected(config, s))) return { status: "disconnected" };
  const data = await read(config, "status.json");
  return data ? summary.parse(data) : null;
}
export async function noteChecks(config: Config) {
  const data = await read(config, "latest.json");
  return data ? index.parse(data).checks : [];
}
export async function save(directory: string, name: string, value: unknown) {
  const path = await inside(directory, name);
  const data = JSON.stringify(value) + "\n";
  if (Buffer.byteLength(data) > limit) throw new Error();
  if ((await readBounded(path, limit))?.toString("utf8") !== data) await writeAtomic(path, data);
}
