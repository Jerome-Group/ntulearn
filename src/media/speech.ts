import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { Problem } from "../config.ts";
import { inside, inspectFile, publish, readBounded } from "../sync/files.ts";
import { type Cue, render, timeLabel } from "./text.ts";

const run = promisify(execFile);
const maxSpeech = 32 * 1024 * 1024;
const modelDigest = "c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d";
let checkedModel: string | undefined;
const duration = z.coerce.number().finite().positive();
const stream = z.object({
  codec_type: z.string(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  duration: duration.optional(),
});
const probeSchema = z.object({ format: z.object({ duration }), streams: z.array(stream) });
const speech = z.object({
  transcription: z
    .array(
      z.object({
        offsets: z
          .object({ from: z.int().nonnegative(), to: z.int().positive() })
          .refine((x) => x.to > x.from),
        text: z.string().trim(),
      }),
    )
    .min(1),
});

export function parseSpeech(result: unknown): Cue[] {
  const cues: Cue[] = [];
  for (const { offsets, text } of speech.parse(result).transcription) {
    if (!text || /^\[BLANK_AUDIO\]$/i.test(text)) continue;
    const sound = text
      .match(/^\[(music|laughter|applause|silence|noise)(?: playing)?\]$/i)?.[1]
      ?.toLowerCase();
    const cue = {
      start: offsets.from / 1000,
      end: offsets.to / 1000,
      text: sound ? "[" + sound + "]" : text,
    };
    const last = cues.at(-1);
    if (sound && last?.text === cue.text && cue.start >= last.start && cue.start - last.end <= 2)
      last.end = Math.max(last.end, cue.end);
    else cues.push(cue);
  }
  return cues;
}

export function probeResult(input: unknown, expected?: number) {
  const data = probeSchema.parse(input);
  const video = data.streams.find((s) => s.codec_type === "video" && s.width && s.height);
  const audio = data.streams.find((s) => s.codec_type === "audio");
  if (!video) throw new Problem("No playable video track.");
  if (!audio) throw new Problem("No audio track.");
  const length = data.format.duration;
  const tolerance = Math.max(2, Math.min(8, 0.01 * length));
  if (
    [audio.duration, video.duration, expected].some(
      (t) => t !== undefined && Math.abs(length - t) > tolerance,
    )
  )
    throw new Problem("Audio, video or expected duration disagree. Inspect the recording.");
  return { duration: length, width: video.width!, height: video.height! };
}

const localInput = [
  "-protocol_whitelist",
  "file",
  "-format_whitelist",
  "mov,matroska,webm,avi,asf,mpeg,mpegts,flv",
];
export async function probe(path: string, expected?: number) {
  const { stdout } = await run(
    "ffprobe",
    [
      "-v",
      "error",
      ...localInput,
      "-show_entries",
      "format=duration:stream=codec_type,width,height,duration",
      "-of",
      "json",
      "-i",
      path,
    ],
    { timeout: 60000, maxBuffer: 1024 * 1024 },
  );
  return probeResult(JSON.parse(stdout), expected);
}

export function providerText(raw: string, duration: number) {
  const body = raw
    .replace(/^\uFEFF/, "")
    .replace(/\s+/gu, " ")
    .trim();
  const issues: string[] = [];
  if (
    !body ||
    /<(?:!doctype|html|body|script|form)\b/i.test(body) ||
    body.includes("\u0000") ||
    body.includes("\uFFFD") ||
    body.replace(/[^\p{L}\p{N}]/gu, "").length < Math.max(2, duration * 0.55)
  )
    issues.push("Missing or sparse transcript text.");
  const paragraphs: string[] = [];
  let current = "",
    prior = "",
    repeats = 0,
    loop = false;
  for (const { segment } of new Intl.Segmenter("en", { granularity: "sentence" }).segment(body)) {
    const line = segment.trim();
    repeats = line === prior ? repeats + 1 : 1;
    prior = line;
    if (repeats >= 4) {
      loop = true;
      continue;
    }
    if (current && (current.length + line.length > 540 || current.length >= 330)) {
      paragraphs.push(current);
      current = "";
    }
    current += (current ? " " : "") + line;
  }
  if (current) paragraphs.push(current);
  if (loop || /(?:^|\s)(\S{1,60}(?:\s\S{1,60}){0,8}\s)(?:\1){5}/iu.test(body))
    issues.push("Repetitive transcript. Check against the recording.");
  if (body.length > 1800 && paragraphs.some((x) => x.length > 1800))
    issues.push("Transcript needs punctuation.");
  return { text: paragraphs.length ? paragraphs.join("\n\n") + "\n" : "", issues };
}

const words = z
  .array(
    z.object({
      t: z.literal("word"),
      s: z.int().nonnegative(),
      e: z.int().nonnegative(),
      w: z.string().trim().min(1),
    }),
  )
  .min(1)
  .max(250000);

export type Dispute = { at: number; phrase: string };
export type SoundCheck = { heard: string; reading: string };
const disputed = /\b((?:[a-zA-Z0-9]{1,32} ){5})(?:wrong|incorrect|mistaken)\b/i;

export function numericConflict(phrase: string, audio: string): SoundCheck | null {
  const match = disputed.exec(phrase);
  if (!match) return null;
  const prefix = match[1]!.toLowerCase();
  const text = audio.replace(/\s+/g, " ");
  const normalized = text.toLowerCase();
  const at = normalized.indexOf(prefix);
  if (at === -1 || at !== normalized.lastIndexOf(prefix)) return null;
  const number =
    /^(?:[+-]?\d{1,9}(?:\.\d{1,9})?|zero|one|two|three|four|five|six|seven|eight|nine|ten)(?=[.!?;,]?(?:\s|$))/i.exec(
      text.slice(at + prefix.length),
    );
  if (!number) return null;
  return { heard: match[0], reading: text.slice(at, at + prefix.length + number[0].length) };
}

export function timedWords(raw: string, input: unknown, length: number, disputes?: Dispute[]) {
  const tokens = words.parse(input);
  if (
    !Number.isFinite(length) ||
    length <= 0 ||
    tokens
      .map((r) => r.w)
      .join("")
      .replace(/\s/g, "") !== raw.replace(/\s/g, "")
  )
    throw new Problem("Check the timing file against the provider transcript.");
  const { issues } = providerText(raw, length);
  const repeat = issues.findIndex((issue) => issue.startsWith("Repetitive transcript"));
  if (repeat >= 0) {
    const text = tokens.map((token) => token.w).join(" ") + " ";
    const repeated = [...text.matchAll(/(?:^|\s)(\S{1,40}(?:\s\S{1,40}){0,8}\s)(?:\1){3,}/giu)];
    const affected = repeated.reduce((n, m) => n + m[0].trim().split(/\s+/).length, 0);
    if (affected && affected <= 24 && affected < tokens.length * 0.02) {
      const word = text.slice(0, repeated[0]!.index).trim().split(/\s+/).filter(Boolean).length;
      const at = tokens[word]!.s / 1000;
      issues[repeat] = "Review brief repetitions against the audio from " + timeLabel(at) + ".";
    }
  }
  let start = 0,
    prior = 0,
    until = 0,
    gap = false;
  const paragraphs: string[] = [];
  let line = "";
  const flush = () => {
    if (line) paragraphs.push("[" + timeLabel(start) + "] " + line);
    line = "";
  };
  for (const item of tokens) {
    const at = item.s / 1000;
    if (at < prior || item.e < item.s) throw new Problem("Check the provider word order.");
    if (at - until >= 90) {
      flush();
      paragraphs.push(
        "[" + timeLabel(until) + " – " + timeLabel(at) + "] [No captions in this interval.]",
      );
      gap = true;
    }
    if (
      at - until > 4 ||
      line.length >= 600 ||
      at - start > 65 ||
      ((at - start >= 28 || line.length > 320) && /[.!?]$/.test(line))
    )
      flush();
    if (!line) start = at;
    line += (line && !/^[,.;!?]/.test(item.w) ? " " : "") + item.w;
    if (disputes && disputes.length < 2 && /^(wrong|incorrect|mistaken)\b/i.test(item.w)) {
      const match = disputed.exec(line);
      if (match && !disputes.some((d) => d.phrase === match[0]))
        disputes.push({ phrase: match[0], at });
    }
    prior = at;
    until = Math.max(until, item.e / 1000);
  }
  flush();
  if (length - until >= 90) {
    paragraphs.push(
      "[" + timeLabel(until) + " – " + timeLabel(length) + "] [No further captions.]",
    );
    gap = true;
  }
  if (gap) issues.push("Check uncued intervals against the audio.");
  if (until > length + 4) issues.push("Caption timings exceed player duration.");
  return { text: paragraphs.join("\n\n") + "\n", issues };
}

export async function decode(path: string, wav?: string) {
  const audio = wav
    ? ["-map", "0:a:0", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]
    : ["-map", "0:a:0"];
  await run(
    "ffmpeg",
    [
      "-nostdin",
      "-v",
      "error",
      "-xerror",
      "-threads",
      "3",
      ...localInput,
      "-i",
      path,
      ...audio,
      "-map",
      "0:v:0",
      "-fps_mode:v",
      "passthrough",
      "-enc_time_base:v",
      "demux",
      "-f",
      "null",
      "-",
    ],
    { timeout: 3600000, maxBuffer: 1024 * 1024 },
  );
}

async function recognize(library: string, folder: string, path: string, start?: number) {
  const evidence = await inside(
    folder,
    start === undefined ? "small.en.json" : "small.en-" + start + ".json",
  );
  let raw = await readBounded(evidence, maxSpeech);
  if (!raw) {
    const model = await inside(library, ".speech/ggml-small.en.bin");
    if (model !== checkedModel) {
      if ((await inspectFile(model))?.sha256 !== modelDigest)
        throw new Problem("Install the verified small.en speech model in the private library.");
      checkedModel = model;
    }
    const temporary = await mkdtemp(join(folder, ".speech-"));
    try {
      const wav = join(temporary, "speech.wav"),
        output = join(temporary, "speech");
      if (start === undefined) await decode(path, wav);
      else
        await run(
          "ffmpeg",
          [
            "-nostdin",
            "-v",
            "error",
            "-xerror",
            ...localInput,
            "-ss",
            String(start),
            "-i",
            path,
            "-t",
            "16",
            "-map",
            "0:a:0",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            wav,
          ],
          { timeout: 60000, maxBuffer: 1024 * 1024 },
        );
      await run(
        "whisper-cli",
        [
          "-m",
          model,
          "-l",
          "en",
          "-t",
          "4",
          "-bo",
          "1",
          "-bs",
          "1",
          "-oj",
          "-np",
          "-of",
          output,
          "-f",
          wav,
        ],
        {
          timeout: 4 * 3600000,
          maxBuffer: 8 * 1024 * 1024,
          env: { ...process.env, TMPDIR: temporary },
        },
      );
      raw = await readBounded(output + ".json", maxSpeech);
      if (!raw) throw new Problem("Speech recognition produced no cues.");
      parseSpeech(JSON.parse(raw.toString("utf8")));
      await publish(evidence, raw);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
  return parseSpeech(JSON.parse(raw.toString("utf8")));
}

export async function compareSpeech(
  library: string,
  folder: string,
  path: string,
  disputes: Dispute[],
) {
  const checks: SoundCheck[] = [];
  for (const { at, phrase } of disputes) {
    const start = Math.max(0, Math.round(at) - 8);
    const cues = await recognize(library, folder, path, start);
    const check = numericConflict(phrase, cues.map((cue) => cue.text).join(" "));
    if (check) checks.push(check);
  }
  return checks;
}

export async function transcribe(library: string, folder: string, path: string, length: number) {
  return render(await recognize(library, folder, path), length);
}
