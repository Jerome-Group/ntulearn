import type { MeteredReader } from "./budget.ts";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { Problem } from "../config.ts";
import { digest } from "../evidence.ts";
import { inside, inspectFile, publish, readBounded, sha256 } from "../sync/files.ts";
import {
  captionWindow,
  partition,
  readBoard,
  validateBoard,
  relevantCaptions,
  type CaptionCheck,
} from "./board.ts";
import type { SoundCheck } from "./speech.ts";
import { checkBody, verifyLesson } from "./lesson.ts";
import { screenImage, screenTimes, type Blank, type Screen } from "./screen.ts";

const seal = z.object({
  videoSha256: digest,
  textSha256: digest,
  timedTextSha256: digest.optional(),
  markdownSha256: digest,
  images: z.array(digest).max(300),
});
type Seal = z.infer<typeof seal>;
type Reading = Awaited<ReturnType<typeof readBoard>>;
type Part = { times: number[]; reading: Reading };

function evidence(folder: string, value: Seal) {
  return {
    markdownPath: join(folder, "Lesson.md"),
    markdownSha256: value.markdownSha256,
    assets: value.images.map((hash) => ({
      name: hash + ".jpg",
      path: join(folder, "assets", hash + ".jpg"),
      sha256: hash,
    })),
  };
}

export async function frozen(root: string, hash: string) {
  const folder = await inside(root, join("Recordings", hash));
  const file = await readBounded(await inside(folder, "Lesson.json"), 512 * 1024);
  if (!file) return null;
  const receipt = seal.parse(JSON.parse(file.toString("utf8")));
  const textPath = await inside(folder, receipt.textSha256 + ".txt");
  if (receipt.videoSha256 !== hash || (await inspectFile(textPath))?.sha256 !== receipt.textSha256)
    throw new Problem("Restore the original recording and caption evidence.");
  if (receipt.timedTextSha256) {
    const timedPath = await inside(folder, receipt.timedTextSha256 + ".txt");
    if ((await inspectFile(timedPath))?.sha256 !== receipt.timedTextSha256)
      throw new Problem("Restore the original timed transcript.");
  }
  const fields = evidence(folder, receipt);
  await verifyLesson(root, { videoSha256: hash, ...fields });
  return { ...fields, textPath, textSha256: receipt.textSha256 };
}

function padded(rect: { left: number; top: number; right: number; bottom: number }): Screen {
  const left = Math.max(0, rect.left - 20),
    top = Math.max(0, rect.top - 22);
  return [
    left,
    top,
    Math.min(1000, rect.right + 20) - left,
    Math.min(1000, rect.bottom + 22) - top,
  ];
}

type Step = { at: number; heading: string; body: string };

function quote(paragraph: string) {
  const entity = (char: string) => "&#" + char.charCodeAt(0) + ";";
  const safe = paragraph
    .replace(/[&<>\\$*_~|\x60@#]/g, entity)
    .replace(/\[(?!\d\d+:\d\d:\d\d)/g, entity)
    .replace(
      /\](?=[([])|:(?=\S)(?!\d)|\bwww\.|\/\/(?=\w)/gi,
      (s) => s.slice(0, -1) + entity(s.at(-1)!),
    );
  return safe.replace(/^/gm, "> ");
}

const cue = /^\[(\d+):(\d\d):(\d\d)(?:[ \t]*[-–—][ \t]*\d+:\d\d:\d\d)?\][ \t]*/;

export function withoutCue(text: string) {
  return text
    .split("\n")
    .map((line) => line.replace(cue, ""))
    .join("\n");
}

function audioNote(line: string, levels: number[]) {
  const gap =
    /^\[(\d+):(\d\d):(\d\d) – (\d+):(\d\d):(\d\d)\] \[No (?:captions in this interval|further captions)\.\]$/.exec(
      line,
    );
  if (!gap) return;
  const start = Number(gap[1]) * 3600 + Number(gap[2]) * 60 + Number(gap[3]);
  const end = Number(gap[4]) * 3600 + Number(gap[5]) * 60 + Number(gap[6]);
  if (end > levels.length || start + 2 >= end) return "Audio coverage could not be verified.";
  return levels.slice(start + 1, end - 1).some((rms) => rms > 100)
    ? "Audio signal detected within the gap. Check playback for missing speech."
    : "Low audio level within the gap. Speech remains unverified.";
}

export function composeLesson(
  text: string,
  steps: Step[],
  blank: Blank[] = [],
  checks: CaptionCheck[] = [],
  levels: number[] = [],
  sound: SoundCheck[] = [],
) {
  const paragraphs = text.trim().split(/\n{2,}/);
  const lines: string[] = [];
  const times = paragraphs.map((line) => {
    const match = cue.exec(line);
    return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null;
  });
  let next: number | null = null;
  for (let i = times.length - 1; i >= 0; i--) {
    next = times[i] ?? next;
    times[i] = next;
  }
  const supported = checks.filter(
    ({ heard }) => text.includes(heard) && text.indexOf(heard) === text.lastIndexOf(heard),
  );
  function speech(paragraph: string) {
    const words = withoutCue(paragraph);
    lines.push(quote(words));
    const note = audioNote(paragraph, levels);
    if (note) lines.push(note);
    for (const { heard, reading } of sound) {
      if (words.includes(heard) && text.indexOf(heard) === text.lastIndexOf(heard))
        lines.push(
          "**Local speech check** A second transcription heard “" +
            reading +
            "”. Verify against playback.",
        );
    }
    for (const { heard, reading } of supported) {
      if (words.includes(heard))
        lines.push("**Caption check** (screen evidence, wording unverified) " + reading);
    }
  }
  let cursor = 0;
  if (!steps.length)
    lines.push("## Speech only", "No readable writing was visible in the sampled screen frames.");
  else if (next !== null)
    lines.push("Quoted paragraphs follow the speaker. The rest describes the board or slides.");
  if (steps.length && blank.length)
    lines.push("The sampled screen was blank during parts of the recording.");
  for (const { at, heading, body } of steps) {
    lines.push("## " + heading, body);
    while (times[cursor] != null && times[cursor]! <= at) {
      speech(paragraphs[cursor++]!);
    }
  }
  if (steps.length && cursor < paragraphs.length)
    lines.push(next === null ? "## Speech" : "## Remaining speech");
  for (; cursor < paragraphs.length; cursor++) speech(paragraphs[cursor]!);
  return lines.join("\n\n") + "\n";
}

export function figureTime(at: number, duration: number) {
  return at >= 3 && at > duration - 0.4 ? at - 2 : at;
}

export async function saveLesson(
  folder: string,
  video: string,
  screen: Screen | undefined,
  videoSha256: string,
  timedTextSha256: string,
  model: string,
  samples: number,
  parts: Part[],
  blank: Blank[],
  duration: number,
  levels: number[] = [],
  sound: SoundCheck[] = [],
) {
  const suggestions: CaptionCheck[] = [];
  const steps: Step[] = [];
  const crops = new Map<string, number>();
  let prior = -1;
  for (const { times, reading } of parts) {
    const { pages, checks } = validateBoard(
      { pages: reading.pages, skipped: reading.skipped, checks: reading.checks },
      times.length,
    );
    suggestions.push(...checks);
    for (const page of pages) {
      const at = times[page.frame - 1]!;
      if (!Number.isFinite(at) || at <= prior)
        throw new Problem("Check the order of the lesson frames.");
      prior = at;
      const step = { at, heading: page.heading.trim(), body: page.body.trim() };
      steps.push(step);
      if (page.figure) {
        const image = await screenImage(
          video,
          figureTime(at, duration),
          screen,
          padded(page.figure),
        );
        const hash = sha256(image);
        if (crops.has(hash)) continue;
        if (crops.size === 300) throw new Problem("Keep at most 300 lesson images.");
        if (!crops.size)
          await mkdir(await inside(folder, "assets"), { recursive: true, mode: 0o700 });
        await publish(await inside(folder, join("assets", hash + ".jpg")), image);
        crops.set(hash, figureTime(at, duration));
        const alt = page.figure.alt
          .replace(/[\[\]\\\r\n]/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        step.body += "\n\n![" + alt + "](./assets/" + hash + ".jpg)";
      }
    }
  }
  const timedPath = await inside(folder, timedTextSha256 + ".txt");
  const input = await readBounded(timedPath, 16 * 1024 * 1024);
  const timedText = input?.toString("utf8") ?? "";
  if (!input || !timedText.trim() || sha256(input) !== timedTextSha256)
    throw new Problem("Missing or changed speech transcript.");
  const text = withoutCue(timedText);
  if (!text.trim()) throw new Problem("The transcript contains only cue times.");
  const textSha256 = sha256(text);
  const textPath = await inside(folder, textSha256 + ".txt");
  const body = composeLesson(timedText, steps, blank, suggestions, levels, sound);
  const images = Array.from(crops.keys());
  checkBody(
    body,
    images.map((h) => h + ".jpg"),
  );
  if (
    (await inspectFile(video))?.sha256 !== videoSha256 ||
    (await inspectFile(timedPath))?.sha256 !== timedTextSha256
  )
    throw new Problem("Source changed while reading the screen.");
  const record = {
    videoSha256,
    textSha256,
    timedTextSha256,
    markdownSha256: sha256(body),
    images,
    figureTimes: Array.from(crops.values()),
    model,
    screen,
    samples,
    blank,
    parts: parts.map(({ times, reading }) => ({
      times,
      used: reading.pages.map((p) => p.frame),
      effort: reading.effort,
      elapsedMs: reading.elapsedMs,
      usage: reading.usage,
    })),
  };
  await publish(textPath, text);
  await publish(await inside(folder, "Lesson.md"), body);
  await publish(await inside(folder, "Lesson.json"), JSON.stringify(record, null, 2) + "\n");
  return { ...evidence(folder, record), textPath, textSha256 };
}

export function readingKey(
  videoSha256: string,
  group: number[],
  screen: Screen | undefined,
  model: string,
  nearby: string,
) {
  return sha256(JSON.stringify([videoSha256, group, screen, model, nearby]));
}

export async function createLesson(
  folder: string,
  video: string,
  videoSha256: string,
  duration: number,
  screen: Screen | undefined,
  text: string,
  reader: MeteredReader,
  sound: SoundCheck[] = [],
) {
  const { times, samples, blank, levels, original } = await screenTimes(video, duration, screen);
  const parts: Part[] = [];
  const work = await inside(folder, ".visual");
  await mkdir(work, { recursive: true, mode: 0o700 });
  const pending = await inspectFile(await inside(folder, "Lesson.md"));
  const legacy = partition(original);
  const oldKey = legacy.length
    ? readingKey(
        videoSha256,
        legacy[0]!,
        screen,
        reader.model,
        captionWindow(text, 0, legacy.length === 1 ? duration + 8 : legacy[0]!.at(-1)! + 9),
      )
    : null;
  const resumeOld = oldKey && (await inspectFile(await inside(work, oldKey + ".json")));
  const groups = resumeOld ? legacy : partition(times, 32);
  let start = 0;
  for (const [i, group] of groups.entries()) {
    const end = i === groups.length - 1 ? duration : group.at(-1)! + 1;
    const from = Math.max(0, start - 28);
    const { captions: nearby, doubtful } = resumeOld
      ? { captions: captionWindow(text, from, end + 8), doubtful: false }
      : relevantCaptions(text, group, from, end + 8);
    start = group.at(-1)!;
    const effort = doubtful ? (reader.reviewEffort ?? "low") : "low";
    const key = readingKey(
      videoSha256,
      group,
      screen,
      reader.model,
      resumeOld ? nearby : JSON.stringify(["screen-v2", effort, nearby]),
    );
    const cache = await inside(work, key + ".json");
    const prior = await readBounded(cache, 512 * 1024);
    if (prior) {
      const data = JSON.parse(prior.toString("utf8"));
      const board = validateBoard(
        { pages: data.pages, skipped: data.skipped, checks: data.checks },
        group.length,
      );
      parts.push({
        times: group,
        reading: { ...board, effort, usage: data.usage, elapsedMs: data.elapsedMs },
      });
      continue;
    }
    if (pending)
      throw new Problem("Restore the lesson receipt or the interrupted reading before retrying.");
    const temp = await mkdtemp(join(work, "frames-"));
    try {
      const frames = [];
      for (const at of group) {
        const path = join(temp, frames.length + ".jpg");
        await writeFile(path, await screenImage(video, at, screen), { flag: "wx", mode: 0o600 });
        frames.push({ path, at });
      }
      const call = await reader.reserve(key, effort, frames.length);
      let accepted = false;
      try {
        const reading = await readBoard(
          reader.executable,
          temp,
          reader.model,
          frames,
          nearby,
          effort,
          call.observe,
        );
        await publish(cache, JSON.stringify(reading) + "\n");
        parts.push({ times: group, reading });
        accepted = true;
      } finally {
        await call.finish(accepted);
      }
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
  return saveLesson(
    folder,
    video,
    screen,
    videoSha256,
    sha256(text),
    reader.model,
    samples,
    parts,
    blank,
    duration,
    levels,
    sound,
  );
}
