import { z } from "zod";
import { mkdir, readdir } from "node:fs/promises";
import { basename, dirname, extname, join, relative } from "node:path";
import { Problem, type Site } from "../config.ts";
import { inside, inspectFile, publish, readBounded, sha256, writeAtomic } from "../sync/files.ts";
import { digest } from "../evidence.ts";
import { HISTORY } from "../sync/history.ts";
import { session } from "./session.ts";
import { decode, probe, providerText, transcribe } from "./speech.ts";
import { parseCaptions, render } from "./text.ts";

export const mediaDirectory = "Recordings";
const recording = z.object({
  id: z.string().min(1).max(128),
  title: z.string().trim().min(1),
  date: z.iso.date().nullable(),
  week: z.int().min(1).max(13).nullable(),
  purpose: z.string().min(1).nullable(),
  notes: z.string(),
  videoPath: z.string(),
  videoSha256: digest,
  textPath: z.string(),
  textSha256: digest,
});
export type Recording = z.infer<typeof recording>;
export type Video = {
  path: string;
  id?: string;
  title: string;
  context: string;
  duration?: number;
  recordedAt?: string;
  captions?: string;
};
const reportSchema = z.object({
  siteId: digest,
  status: z.enum(["complete", "partial", "failed", "refused"]),
  recordings: z.array(recording),
  errors: z.array(z.string()),
});
export type Report = z.infer<typeof reportSchema>;

const videoSuffix = /\.(?:mp4|m4v|mov|mkv|webm|avi|wmv|flv)$/i;

export function localVideo(path: string): Video {
  const name = basename(path, extname(path)).replace(/^\d+\s+/, "");
  const title = /^ultraDocumentBody\b/i.test(name)
    ? basename(dirname(path)).replace(/^\d+\s+/, "")
    : name;
  return {
    path,
    title: title.replaceAll("_", " ").replace(/\s+/g, " ").trim(),
    context: dirname(path),
  };
}

export async function* localVideos(root: string, dir = ""): AsyncGenerator<Video> {
  const children = await readdir(dir ? await inside(root, dir) : root, { withFileTypes: true });
  for (const entry of children.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".") || (!dir && [HISTORY, mediaDirectory].includes(entry.name)))
      continue;
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink())
      throw new Problem("Review linked content before scanning retained recordings.");
    if (entry.isDirectory()) yield* localVideos(root, path);
    else if (videoSuffix.test(entry.name) && entry.isFile()) yield localVideo(path);
  }
}

export async function saveText(root: string, text: string) {
  const digest = sha256(text);
  const path = await inside(root, digest + ".txt");
  await publish(path, text);
  return { textPath: path, textSha256: digest };
}

async function captionsAt(root: string, source: Video, duration: number) {
  const stem = source.path.slice(0, -extname(source.path).length);
  const candidates = source.captions ? [source.captions] : [stem + ".vtt", stem + ".srt"];
  for (const relativePath of candidates) {
    const bytes = await readBounded(await inside(root, relativePath), 16 * 1024 * 1024);
    if (!bytes) continue;
    const raw = bytes.toString("utf8");
    try {
      const result = /\.txt$/i.test(relativePath)
        ? providerText(raw, duration)
        : render(parseCaptions(raw), duration);
      if (!result.issues.length) return result.text;
    } catch {
      continue;
    }
  }
  return null;
}

async function record(library: string, site: Site, source: Video, path: string, digest: string) {
  const folder = await inside(site.destination, join(mediaDirectory, digest));
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const { duration } = await probe(path, source.duration);
  let text = await captionsAt(site.destination, source, duration);
  let method = "Provider captions.";
  const reviewed = await readBounded(await inside(folder, "Reviewed.txt"), 16 * 1024 * 1024);
  if (reviewed) {
    const supplied = reviewed.toString("utf8").trim();
    if (providerText(supplied, duration).issues.length)
      throw new Problem("Review the corrected transcript for gaps, markup or repeated text.");
    text = supplied + "\n";
    method = "Reviewed local transcript.";
  }
  if (text) {
    const checked = join(folder, "decoded");
    if ((await readBounded(checked, 100))?.toString() !== digest) {
      await decode(path);
      await publish(checked, digest);
    }
  } else {
    const result = await transcribe(library, folder, path, duration);
    if (result.issues.length) {
      if (result.text)
        await publish(join(folder, "review-" + sha256(result.text) + ".txt"), result.text);
      throw new Problem(result.issues.join(" "));
    }
    text = result.text;
    method = "Local speech recognition (English).";
  }
  const resolved = site.recordings?.[digest];
  const evidence = session({
    ...source,
    recordedAt: resolved?.date ?? source.recordedAt,
    weekStarts: site.weekStarts,
  });
  if (resolved) {
    if (resolved.date && evidence.date !== resolved.date)
      throw new Problem("Recording date conflicts with the title.");
    evidence.week = resolved.week ?? evidence.week;
    evidence.purpose = resolved.purpose ?? evidence.purpose;
    evidence.notes = resolved.notes;
  }
  const { textPath, textSha256 } = await saveText(folder, text);
  if ((await inspectFile(path))?.sha256 !== digest)
    throw new Problem("Recording changed during transcription.");
  return {
    id: source.id ?? digest,
    title: source.title,
    ...evidence,
    notes: [evidence.notes, method].filter(Boolean).join(" "),
    videoPath: path,
    videoSha256: digest,
    textPath,
    textSha256,
  };
}

export async function saveReport(site: Site, report: Report) {
  await verifyPairs(site, report);
  const path = await inside(site.destination, "recordings.json");
  const data = JSON.stringify(report, null, 2) + "\n";
  if ((await readBounded(path, 32 * 1024 * 1024))?.toString("utf8") !== data)
    await writeAtomic(path, data);
}

export async function prepareRecordings(
  library: string,
  site: Site,
  sources: AsyncIterable<Video> | Iterable<Video>,
  report: Report,
  progress?: (n: number, problem?: string) => void,
) {
  const previous = await readReport(site);
  const seen = new Set<string>();
  let duplicates = 0,
    attempts = 0;
  for await (const source of sources) {
    attempts++;
    try {
      const path = await inside(site.destination, source.path);
      const digest = (await inspectFile(path))?.sha256;
      if (!digest) throw new Problem("Missing recording file.");
      if (seen.has(digest)) {
        duplicates++;
        continue;
      }
      const item = await record(library, site, source, path, digest);
      if (report.recordings.some((x) => x.id === item.id))
        throw new Problem("Ambiguous recording identity. Check edition and course.");
      report.recordings.push(item);
      seen.add(digest);
      progress?.(attempts);
    } catch (error) {
      const issue =
        error instanceof Problem
          ? error.message
          : "Check the local recording, installed media tools and free space.";
      report.errors.push((source.id ?? source.path) + " · " + issue);
      progress?.(attempts, issue);
    }
  }
  for (const prior of previous?.recordings ?? []) {
    if (seen.has(prior.videoSha256) || report.recordings.some((item) => item.id === prior.id))
      continue;
    try {
      await verifyPairs(site, { ...report, status: "partial", recordings: [prior] });
      report.recordings.push(prior);
      report.errors.push(
        prior.id + " · Kept the previous verified pair. Its current edition is unconfirmed.",
      );
    } catch {
      report.errors.push(
        prior.id + " · Check the previous recording and transcript. Their hashes no longer match.",
      );
    }
  }
  for (const item of report.recordings) {
    const unknown = [!item.date && "date", !item.week && "week", !item.purpose && "purpose"].filter(
      Boolean,
    );
    if (unknown.length)
      report.errors.push(item.id + " · Verify session " + unknown.join(", ") + ".");
  }
  if (report.errors.length && report.status === "complete") report.status = "partial";
  await saveReport(site, report);
  return { attempts, duplicates, ready: report.recordings.length };
}

export function relativeMediaPath(site: Pick<Site, "destination">, path: string) {
  const name = relative(site.destination, path);
  if (name.startsWith("../") || name === ".." || !name)
    throw new Problem("Recording outside its offering.");
  return name;
}

export async function verifyPairs(site: Pick<Site, "siteId" | "destination">, input: unknown) {
  const report = reportSchema.parse(input);
  if (report.siteId !== site.siteId || (report.status === "complete" && report.errors.length))
    throw new Problem("Inconsistent recording report. Check site and coverage.");
  const ids = new Set<string>();
  for (const r of report.recordings) {
    if (
      ids.has(r.id) ||
      r.videoPath === r.textPath ||
      !videoSuffix.test(r.videoPath) ||
      !r.textPath.endsWith(".txt")
    )
      throw new Problem("Invalid or duplicate recording reference.");
    ids.add(r.id);
    for (const [path, hash] of [
      [r.videoPath, r.videoSha256],
      [r.textPath, r.textSha256],
    ] as const) {
      if (
        (await inside(site.destination, relativeMediaPath(site, path))) !== path ||
        hash !== (await inspectFile(path))?.sha256
      )
        throw new Problem("A recording or transcript changed. Check the referenced files.");
    }
    if (!(await readBounded(r.textPath, 16 * 1024 * 1024))?.toString("utf8").trim())
      throw new Problem("Empty transcript.");
  }
  return ids.size;
}

export async function readReport(site: Site) {
  const data = await readBounded(
    await inside(site.destination, "recordings.json"),
    32 * 1024 * 1024,
  );
  if (!data) return null;
  const report = reportSchema.parse(JSON.parse(data.toString("utf8")));
  if (report.siteId !== site.siteId) throw new Problem("Different site in recordings.json.");
  return report;
}
