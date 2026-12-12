import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { Problem, type VisualReader } from "../config.ts";
import { digest } from "../evidence.ts";
import { inside, inspectFile, publish, readBounded, sha256 } from "../sync/files.ts";
import { captionWindow, partition, readBoard, validateBoard } from "./board.ts";
import { checkBody, verifyLesson } from "./lesson.ts";
import { screenImage, screenTimes, type Blank, type Screen } from "./screen.ts";
import { timeLabel } from "./text.ts";

const seal = z.object({
  videoSha256: digest,
  textSha256: digest,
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

export function composeLesson(text: string, steps: Step[], blank: Blank[] = []) {
  const paragraphs = text.trim().split(/\n{2,}/);
  const lines: string[] = [];
  const times = paragraphs.map((line) => {
    const match = /^\[(\d+):(\d\d):(\d\d)/.exec(line);
    return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null;
  });
  let next: number | null = null;
  for (let i = times.length - 1; i >= 0; i--) {
    next = times[i] ?? next;
    times[i] = next;
  }
  let cursor = 0;
  if (!steps.length)
    lines.push("## Speech only", "No readable writing was visible in the sampled screen frames.");
  else if (next !== null)
    lines.push(
      "Each section ends at the frame showing the work. Quoted paragraphs follow the speech.",
    );
  if (steps.length && blank.length)
    lines.push(
      "The sampled screen was blank during " +
        blank.map(([a, b]) => timeLabel(a) + "–" + timeLabel(b)).join(", ") +
        ".",
    );
  for (const { at, heading, body } of steps) {
    const first = times[cursor];
    const end = timeLabel(at);
    const label = first != null && first < Math.floor(at) ? timeLabel(first) + "–" + end : end;
    lines.push("## " + label + " · " + heading, body);
    while (times[cursor] != null && times[cursor]! <= at) lines.push(quote(paragraphs[cursor++]!));
  }
  if (steps.length && cursor < paragraphs.length)
    lines.push(next === null ? "## Speech" : "## Remaining speech");
  for (; cursor < paragraphs.length; cursor++) lines.push(quote(paragraphs[cursor]!));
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
  textSha256: string,
  model: string,
  samples: number,
  parts: Part[],
  blank: Blank[],
  duration: number,
) {
  const steps: Step[] = [];
  const crops = new Map<string, number>();
  let prior = -1;
  for (const { times, reading } of parts) {
    const { pages } = validateBoard(
      { pages: reading.pages, skipped: reading.skipped },
      times.length,
    );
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
  const text = await readBounded(await inside(folder, textSha256 + ".txt"), 16 * 1024 * 1024);
  if (!text?.toString("utf8").trim() || sha256(text) !== textSha256)
    throw new Problem("Missing or changed speech transcript.");
  const body = composeLesson(text.toString("utf8"), steps, blank);
  const images = Array.from(crops.keys());
  checkBody(
    body,
    images.map((h) => h + ".jpg"),
  );
  if (
    (await inspectFile(video))?.sha256 !== videoSha256 ||
    (await inspectFile(await inside(folder, textSha256 + ".txt")))?.sha256 !== textSha256
  )
    throw new Problem("Source changed while reading the screen.");
  const record = {
    videoSha256,
    textSha256,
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
      elapsedMs: reading.elapsedMs,
      usage: reading.usage,
    })),
  };
  await publish(await inside(folder, "Lesson.md"), body);
  await publish(await inside(folder, "Lesson.json"), JSON.stringify(record, null, 2) + "\n");
  return evidence(folder, record);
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
  reader: VisualReader,
) {
  const { times, samples, blank } = await screenTimes(video, duration, screen);
  const parts: Part[] = [];
  const work = await inside(folder, ".visual");
  await mkdir(work, { recursive: true, mode: 0o700 });
  const pending = await inspectFile(await inside(folder, "Lesson.md"));
  const groups = partition(times);
  let start = 0;
  for (const [i, group] of groups.entries()) {
    const end = i === groups.length - 1 ? duration : group.at(-1)! + 1;
    const nearby = captionWindow(text, Math.max(0, start - 28), end + 8);
    start = group.at(-1)!;
    const key = readingKey(videoSha256, group, screen, reader.model, nearby);
    const cache = await inside(work, key + ".json");
    const prior = await readBounded(cache, 512 * 1024);
    if (prior) {
      const data = JSON.parse(prior.toString("utf8"));
      const board = validateBoard({ pages: data.pages, skipped: data.skipped }, group.length);
      parts.push({
        times: group,
        reading: { ...board, usage: data.usage, elapsedMs: data.elapsedMs },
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
      const reading = await readBoard(reader.executable, temp, reader.model, frames, nearby);
      await publish(cache, JSON.stringify(reading) + "\n");
      parts.push({ times: group, reading });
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
  );
}
