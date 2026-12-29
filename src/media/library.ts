import { z } from "zod";
import { mkdir, readdir } from "node:fs/promises";
import { basename, dirname, extname, join, relative } from "node:path";
import type { MeteredReader } from "./budget.ts";
import { Problem, type Site } from "../config.ts";
import { inside, inspectFile, publish, readBounded, sha256, writeAtomic } from "../sync/files.ts";
import { type Entry, digest } from "../evidence.ts";
import { HISTORY, history } from "../sync/history.ts";
import { frozen, createLesson } from "./visual.ts";
import { lessonFields } from "./lesson.ts";
import { session, teaching } from "./session.ts";
import {
  type Dispute,
  compareSpeech,
  decode,
  probe,
  providerText,
  timedWords,
  transcribe,
} from "./speech.ts";
import { parseCaptions, render } from "./text.ts";

export const mediaDirectory = "Recordings";
const recording = z.object({
  id: z.string().min(1).max(128),
  title: z.string().trim().min(1),
  date: z.iso.date().nullable(),
  dateBasis: z.literal("teaching-monday").optional(),
  week: z.int().min(1).max(13).nullable(),
  purpose: z.string().min(1).nullable(),
  notes: z.string(),
  videoPath: z.string(),
  videoSha256: digest,
  textPath: z.string(),
  textSha256: digest,
  ...lessonFields,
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
  timings?: string;
  retired?: boolean;
};
const reportSchema = z.object({
  siteId: digest,
  status: z.enum(["complete", "partial", "failed", "refused"]),
  recordings: z.array(recording),
  libraryOnly: z.array(recording).optional(),
  errors: z.array(z.string()),
});
export type Report = z.infer<typeof reportSchema>;

export function allPairs(report: Report) {
  return report.libraryOnly ? [...report.recordings, ...report.libraryOnly] : report.recordings;
}

const videoSuffix = /\.(?:mp4|m4v|mov|mkv|webm|avi|wmv|flv)$/i;

export function localVideo(path: string): Video {
  const name = basename(path, extname(path)).replace(/^\d+\s+/, "");
  const lecture = basename(dirname(path)).match(/^\d+\s+(Lecture\s+\d+)(?![\da-z])/i)?.[1];
  if (lecture && /\bTopic \d+/i.test(name))
    return {
      path,
      title: lecture + " · " + name.replace(/^Video Lecture[ _:–-]+/i, ""),
      context: dirname(path),
    };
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

export async function inventoryVideos(site: Site, entries: Entry[]) {
  const current = new Map(
    entries
      .filter((e) => e.kind === "attachment" && videoSuffix.test(e.relativePath))
      .map((e) => [e.relativePath, e]),
  );
  const retired = new Set<string>();
  for (const entry of current.values()) {
    for (const prior of await history(site.destination, entry.sourceIdentity)) {
      if (prior.sha256 !== entry.sha256) retired.add(prior.relativePath);
    }
  }
  const sources: Video[] = [];
  for await (const source of localVideos(site.destination)) {
    const entry = current.get(source.path);
    if (entry) {
      const suffix =
        " [source " + entry.sourceIdentity + " revision " + entry.sha256.slice(0, 24) + "]";
      if (source.title.endsWith(suffix)) source.title = source.title.slice(0, -suffix.length);
    } else if (retired.has(source.path)) source.retired = true;
    sources.push(source);
  }
  return sources;
}

export async function saveText(root: string, text: string) {
  const digest = sha256(text);
  const path = await inside(root, digest + ".txt");
  await publish(path, text);
  return { textPath: path, textSha256: digest };
}

async function captionsAt(root: string, source: Video, duration: number, disputes: Dispute[]) {
  const stem = source.path.slice(0, -extname(source.path).length);
  const candidates = source.captions
    ? [source.captions]
    : [stem + ".vtt", stem + ".srt", stem + ".txt"];
  for (const relativePath of candidates) {
    const bytes = await readBounded(await inside(root, relativePath), 16 * 1024 * 1024);
    if (!bytes) {
      if (source.captions) throw new Problem("Restore the downloaded transcript before retrying.");
      continue;
    }
    const raw = bytes.toString("utf8");
    try {
      if (source.timings && /\.txt$/i.test(relativePath)) {
        const data = await readBounded(await inside(root, source.timings), 32 * 1024 * 1024);
        if (data) {
          const input = JSON.parse(data.toString("utf8"));
          const result = timedWords(raw, input, duration, disputes);
          if (result.issues.some((issue) => issue.includes("exceed"))) {
            const subset = input.filter((item: { s: number }) => item.s < duration * 1000);
            const shorter = timedWords(
              subset.map((item: { w: string }) => item.w).join(" "),
              subset,
              duration,
            );
            return shorter.text.trimEnd() + "… [Recording ends here.]\n";
          }
          return result.text;
        }
      }
      const result = /\.txt$/i.test(relativePath)
        ? providerText(raw, duration)
        : render(parseCaptions(raw), duration);
      if (result.text.trim() && !/\0|\uFFFD|<(?:html|body|script|form)\b/i.test(result.text))
        return result.text;
    } catch {
      throw new Problem(
        "Check the supplied transcript and timing evidence. The audio was not retranscribed.",
      );
    }
    throw new Problem("No readable text in the supplied captions.");
  }
  return null;
}

async function record(
  library: string,
  site: Site,
  source: Video,
  path: string,
  digest: string,
  previous?: Recording,
  reader?: MeteredReader,
) {
  const folder = await inside(site.destination, join(mediaDirectory, digest));
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const { duration } = await probe(path, source.duration);
  const resolved = site.recordings?.[digest];
  const evidence = session({
    ...source,
    recordedAt: resolved?.date ?? source.recordedAt,
    weekStarts: site.weekStarts,
    instructionalWeek: resolved?.date ? undefined : resolved?.week,
  });
  if (resolved) {
    if (resolved.date && evidence.date !== resolved.date)
      throw new Problem("Recording date conflicts with the title.");
    evidence.week = resolved.week ?? evidence.week;
    evidence.purpose = resolved.purpose ?? evidence.purpose;
    evidence.notes = resolved.notes + (evidence.dateBasis ? " " + evidence.notes : "");
  }
  const identity = {
    id: source.id ?? digest,
    title: source.title,
    ...evidence,
    videoPath: path,
    videoSha256: digest,
  };
  const fixed = await frozen(site.destination, digest);
  if (
    previous?.markdownPath &&
    (!fixed ||
      fixed.markdownSha256 !== previous.markdownSha256 ||
      fixed.textSha256 !== previous.textSha256)
  )
    throw new Problem(
      "Restore the finished lesson and its original receipt. No replacement was generated.",
    );
  if (fixed) return { ...identity, notes: evidence.notes + " Visual transcript.", ...fixed };
  const eligible = teaching(site, source.title, source.context, evidence.purpose);
  if (site.visualLessons === false || (reader && !eligible)) {
    if (previous) return { ...previous, videoPath: path, title: source.title };
    if (!eligible) return null;
    throw new Problem("Run a manual pull for this new teaching recording.");
  }
  const disputes: Dispute[] = [];
  let text = await captionsAt(site.destination, source, duration, disputes);
  let method = "Provider captions.";
  const reviewed = await readBounded(await inside(folder, "Reviewed.txt"), 16 * 1024 * 1024);
  if (reviewed) {
    const supplied = reviewed.toString("utf8").trim();
    if (providerText(supplied, duration).issues.length)
      throw new Problem("Review the corrected transcript for gaps, markup or repeated text.");
    text = supplied + "\n";
    method = "Reviewed local transcript.";
  } else if (!text && previous) {
    const saved = await inside(folder, previous.textSha256 + ".txt");
    const copy = await readBounded(saved, 16 * 1024 * 1024);
    if (
      saved !== previous.textPath ||
      !copy ||
      sha256(copy) !== previous.textSha256 ||
      !copy.toString("utf8").trim()
    )
      throw new Problem("Restore the retained transcript before reading the screen.");
    text = copy.toString("utf8");
    method = "Retained transcript.";
  }
  if (text && !(reader && eligible)) {
    const checked = join(folder, "decoded");
    if ((await readBounded(checked, 100))?.toString() !== digest) {
      await decode(path);
      await publish(checked, digest);
    }
  } else if (!text) {
    const result = await transcribe(library, folder, path, duration);
    if (result.issues.length) {
      if (result.text)
        await publish(join(folder, "review-" + sha256(result.text) + ".txt"), result.text);
      throw new Problem(result.issues.join(" "));
    }
    text = result.text;
    method = "Local speech recognition (English).";
  }
  const savedText = await saveText(folder, text);
  if ((await inspectFile(path))?.sha256 !== digest)
    throw new Problem("Recording changed during transcription.");

  if (reader && eligible) {
    const sound =
      reviewed || !disputes.length ? [] : await compareSpeech(library, folder, path, disputes);
    const lesson = await createLesson(
      folder,
      path,
      digest,
      duration,
      resolved?.screen,
      text,
      reader,
      sound,
    );
    return {
      ...identity,
      notes: evidence.notes + " Visual transcript.",
      ...lesson,
    };
  }
  return {
    ...identity,
    notes: [evidence.notes, method].filter(Boolean).join(" "),
    ...savedText,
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
  reader?: MeteredReader,
  weekly = false,
) {
  const previous = await readReport(site);
  const earlier = previous ? allPairs(previous) : [];
  const held = new Set(previous?.libraryOnly?.map((r) => r.videoSha256));
  if (site.visualLessons === false) for (const r of earlier) held.add(r.videoSha256);
  const seen = new Set<string>();
  const standalone = new Map<string, Video>();
  const failed = new Set<string>();
  let duplicates = 0,
    attempts = 0;
  for await (const source of sources) {
    attempts++;
    let digest: string | undefined;
    try {
      const path = await inside(site.destination, source.path);
      digest = (await inspectFile(path))?.sha256;
      if (!digest) throw new Problem("Missing recording file.");
      if (seen.has(digest) || failed.has(digest)) {
        duplicates++;
        continue;
      }
      const prior = earlier.find((r) => r.videoSha256 === digest);
      const override = site.recordings?.[digest];
      if (
        source.retired ||
        (weekly &&
          (override?.nonTeaching ||
            !teaching(site, source.title, source.context, override?.purpose ?? null)))
      ) {
        if (prior) {
          held.add(digest);
          report.recordings.push(prior);
          seen.add(digest);
        } else standalone.set(digest, source);
        continue;
      }
      const item = await record(library, site, source, path, digest, prior, reader);
      if (!item) {
        if (!standalone.has(digest)) standalone.set(digest, source);
        continue;
      }
      if (report.recordings.some((x) => x.id === item.id))
        throw new Problem("Ambiguous recording identity. Check edition and course.");
      if (reader) {
        if (teaching(site, item.title, source.context, item.purpose)) held.delete(digest);
        else held.add(digest);
      }
      report.recordings.push(item);
      seen.add(digest);
      progress?.(attempts);
    } catch (error) {
      if (digest) failed.add(digest);
      const issue =
        error instanceof Problem
          ? error.message
          : "Check the local recording, installed media tools and free space.";
      report.errors.push((source.id ?? source.path) + " · " + issue);
      progress?.(attempts, issue);
    }
  }
  for (const prior of earlier) {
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
  if (held.size) {
    report.libraryOnly = report.recordings.filter((r) => held.has(r.videoSha256));
    report.recordings = report.recordings.filter((r) => !held.has(r.videoSha256));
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
  const pairs = allPairs(report);
  for (const item of pairs) standalone.delete(item.videoSha256);
  return { attempts, duplicates, ready: pairs.length, standalone: [...standalone.values()] };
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
  for (const r of allPairs(report)) {
    if (
      ids.has(r.id) ||
      (r.dateBasis && (!r.date || !r.week || new Date(r.date).getUTCDay() !== 1)) ||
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
    const fixed = await frozen(site.destination, r.videoSha256);
    if (
      fixed
        ? r.markdownPath !== fixed.markdownPath ||
          r.markdownSha256 !== fixed.markdownSha256 ||
          r.textPath !== fixed.textPath ||
          r.textSha256 !== fixed.textSha256 ||
          JSON.stringify(r.assets) !== JSON.stringify(fixed.assets)
        : r.markdownPath !== undefined || r.markdownSha256 !== undefined || r.assets !== undefined
    )
      throw new Problem(
        "Restore the original lesson receipt, transcript and images before retrying.",
      );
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
