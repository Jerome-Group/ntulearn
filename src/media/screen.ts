import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { Problem } from "../config.ts";

export type Screen = [number, number, number, number];
const frameSize = 160 * 90;
const exec = promisify(execFile);
const input = [
  "-nostdin",
  "-v",
  "error",
  "-xerror",
  "-threads",
  "2",
  "-protocol_whitelist",
  "file",
  "-format_whitelist",
  "mov,matroska,webm,avi,asf,mpeg,mpegts,flv",
];
function crop(r: Screen | undefined) {
  if (!r) return "";
  const [x, y, w, h] = r;
  if (
    !r.every(Number.isInteger) ||
    Math.min(x, y) < 0 ||
    Math.min(w, h) < 20 ||
    x + w > 1000 ||
    y + h > 1000
  )
    throw new Problem("Check the screen rectangle against the video.");
  return "crop=iw*" + w + "/1000:ih*" + h + "/1000:iw*" + x + "/1000:ih*" + y + "/1000,";
}
function difference(a: Buffer, b: Buffer) {
  let erased = 0,
    added = 0;
  for (let i = 0; i < a.length; i++) {
    const delta = b[i]! - a[i]!;
    if (delta > 10) erased += Math.min(70, delta - 10);
    if (delta < -10) added += Math.min(70, -delta - 10);
  }
  return { erased, added };
}

export type Blank = [number, number];
export function scanScreens(step: number, compact = true) {
  const blank: Blank[] = [];
  let dark: number | undefined;
  const endBlank = (t: number) => {
    if (dark !== undefined && t - dark >= 90) blank.push([dark, t]);
    dark = undefined;
  };
  let last: Buffer | undefined,
    reference: Buffer | undefined,
    start = 0,
    n = 0;
  const candidates: { at: number; score: number; continuedAt?: number }[] = [];
  let previous: Buffer | undefined;
  const end = (score: number) => {
    if (last && n > start) {
      const at = (n - 0.5) * step;
      const prior = candidates.at(-1);
      if (prior && previous && at - prior.at <= 150) {
        const { added, erased } = difference(previous, last);
        if (
          !erased &&
          added < 5500 &&
          previous.reduce((sum, pixel) => sum + pixel, 0) > 128 * frameSize
        )
          prior.continuedAt = at;
      }
      candidates.push({ at, score });
      previous = last;
    }
    start = n;
    reference = undefined;
  };
  function push(next: Buffer) {
    if (next.length !== frameSize) throw new Problem("Incomplete screen frame.");
    let low = 255,
      high = 0;
    for (const p of next) {
      if (p < low) low = p;
      if (p > high) high = p;
    }
    if (high - low < 18 || high < 24) {
      dark ??= n * step;
      end(50000);
      last = undefined;
      previous = undefined;
    } else {
      endBlank(n * step);
      if (last && reference) {
        const { erased, added } = difference(last, next);
        const total = difference(reference, next);
        const age = (n - start) * step;
        if (erased > 1600 && erased + added > 3800) end(erased + Math.min(erased, added));
        else if (age >= 90 && total.added + total.erased > 2700) end(1400);
      }
      reference ??= next;
      last = next;
    }
    n++;
  }
  function finish() {
    end(50000);
    const limit = Math.max(4, Math.ceil((n * step) / 50));
    const selected: typeof candidates = [];
    const spacing = Math.min(14, (n * step) / 5);
    for (const candidate of candidates.sort((a, b) => b.score - a.score || b.at - a.at)) {
      if (selected.every((item) => Math.abs(item.at - candidate.at) >= spacing))
        selected.push(candidate);
      if (selected.length >= limit) break;
    }
    endBlank(n * step);
    selected.sort((a, b) => a.at - b.at);
    const times: number[] = [];
    let first = selected[0]?.at ?? 0;
    for (const [i, item] of selected.entries()) {
      const next = selected[i + 1];
      if (compact && next && next.at - first <= 150 && item.continuedAt === next.at) continue;
      times.push(item.at);
      if (next) first = next.at;
    }
    return { times, blank, original: selected.map((x) => x.at) };
  }
  return { push, finish };
}

export async function screenTimes(path: string, duration: number, screen?: Screen, compact = true) {
  const step = Math.min(duration, duration < 900 ? 2 : 3);
  const scan = scanScreens(step, compact);
  const filter = crop(screen) + "scale=160:90:flags=area,format=gray";
  const child = spawn(
    "ffmpeg",
    [
      ...input,
      "-i",
      path,
      "-map",
      "0:a:0",
      "-ac",
      "1",
      "-ar",
      "8000",
      "-f",
      "s16le",
      "pipe:3",
      "-map",
      "0:v:0",
      "-vf",
      "fps=1/" + step + "," + filter,
      "-f",
      "rawvideo",
      "pipe:1",
    ],
    { stdio: ["ignore", "pipe", "ignore", "pipe"] },
  );
  const levels: number[] = [];
  let count = 0,
    energy = 0;
  let odd: Buffer | undefined;
  const audio = child.stdio[3]!;
  audio.on("data", (data: Buffer) => {
    const chunk = odd ? Buffer.concat([odd, data]) : data;
    odd = chunk.length % 2 ? chunk.subarray(-1) : undefined;
    for (let i = 0; i + 1 < chunk.length; i += 2) {
      energy += chunk.readInt16LE(i) ** 2;
      if (++count === 8000) {
        levels.push(Math.sqrt(energy / count));
        count = energy = 0;
      }
    }
  });
  const done = new Promise<number | null>((resolve) => {
    child.on("error", () => resolve(null));
    child.on("close", resolve);
  });
  let chunk: Buffer = Buffer.alloc(0),
    n = 0;
  try {
    for await (const piece of child.stdout!) {
      chunk = chunk.length ? Buffer.concat([chunk, piece]) : piece;
      while (chunk.length >= frameSize) {
        scan.push(chunk.subarray(0, frameSize));
        n++;
        chunk = chunk.subarray(frameSize);
      }
    }
    if (
      (await done) !== 0 ||
      chunk.length ||
      !n ||
      Math.abs(n * step - duration) > Math.max(3, 2 * step)
    )
      throw new Problem("Could not scan the full video. Check the video track and FFmpeg.");
    if (count) levels.push(Math.sqrt(energy / count));
    const { times, blank, original } = scan.finish();
    return {
      samples: n,
      times,
      original,
      levels,
      blank: blank.map(([a, b]): Blank => [a, Math.min(duration, b)]),
    };
  } finally {
    if (child.exitCode === null) child.kill();
  }
}

export async function screenImage(path: string, at: number, screen?: Screen, box?: Screen) {
  const filter = crop(screen) + crop(box) + "scale='min(1280,iw)':-2:flags=lanczos";
  const { stdout } = await exec(
    "ffmpeg",
    [
      ...input,
      "-ss",
      String(at),
      "-i",
      path,
      "-map",
      "0:v:0",
      "-frames:v",
      "1",
      "-vf",
      filter,
      "-q:v",
      "2",
      "-f",
      "image2pipe",
      "-c:v",
      "mjpeg",
      "-",
    ],
    { encoding: "buffer", timeout: 90000, maxBuffer: 8 * 1024 * 1024 },
  );
  if (!stdout.length) throw new Problem("The selected screen could not be decoded.");
  return stdout;
}
