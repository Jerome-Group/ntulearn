import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { Problem } from "../config.ts";
import { digest } from "../evidence.ts";
import type { Recording } from "../media/library.ts";
import { withoutCue } from "../media/visual.ts";
import { inside, publish, readBounded, sha256 } from "../sync/files.ts";

const exec = promisify(execFile);
const options = { encoding: "buffer", timeout: 30000, maxBuffer: 8 * 1024 * 1024 } as const;
const pageText = z.array(z.string().max(12000)).min(1).max(256);
export async function renderPage(folder: string, page: number, size = 960) {
  const { stdout } = await exec(
    "pdftoppm",
    [
      "-f",
      String(page),
      "-l",
      String(page),
      "-singlefile",
      "-scale-to",
      String(size),
      "-jpeg",
      join(folder, "source.pdf"),
    ],
    options,
  );
  if (stdout[0] !== 255 || stdout[1] !== 216)
    throw new Problem("Could not render the registered PDF.");
  const path = join(folder, String(page) + ".jpg");
  await writeFile(path, stdout, { mode: 0o600 });
  return path;
}

function readable(pages: string[]) {
  if (!pages.some((s) => /\p{L}{3,}/u.test(s)))
    throw new Problem("No readable content in the registered PDF. Inspect the scan.");
  return pages;
}

async function recognize(path: string) {
  const ocr = await exec("tesseract", [path, "stdout", "-l", "eng", "--psm", "6"], {
    ...options,
    env: { ...process.env, OMP_THREAD_LIMIT: "1" },
  });
  return ocr.stdout.toString("utf8").slice(0, 12000);
}

export async function pages(directory: string, folder: string, hash: string) {
  const cache = await inside(directory, hash + ".pages.json");
  const previous = await readBounded(cache, 16 * 1024 * 1024);
  if (previous) {
    const data = z
      .strictObject({ pages: pageText, seal: digest })
      .parse(JSON.parse(previous.toString("utf8")));
    if (data.seal !== sha256(hash + JSON.stringify(data.pages)))
      throw new Problem("Check the local PDF text cache.");
    return readable(data.pages);
  }
  const { stdout } = await exec(
    "pdftotext",
    ["-layout", "-enc", "UTF-8", "-l", "257", join(folder, "source.pdf"), "-"],
    options,
  );
  const texts = stdout.toString("utf8").split("\f");
  if (!texts.at(-1)?.trim()) texts.pop();
  if (!texts.length || texts.length > 256)
    throw new Problem("Check the registered PDF. Review supports 1 to 256 pages.");
  const pages: string[] = [];
  for (let i = 0; i < texts.length; i++) {
    let value = texts[i]!;
    if ((value.match(/\p{L}{3,}/gu)?.length ?? 0) < 5) {
      const path = await renderPage(folder, i + 1, 1440);
      value += " " + (await recognize(path));
    }
    pages.push(value.trim().slice(0, 12000));
  }
  await publish(
    cache,
    JSON.stringify({ pages, seal: sha256(hash + JSON.stringify(pages)) }) + "\n",
  );
  return readable(pages);
}

export type Passage = { at: number; speech: string; context: string };
export async function passages(siteRoot: string, r: Recording) {
  const path = await inside(siteRoot, "Recordings/" + r.videoSha256);
  const receipt = await readBounded(await inside(path, "Lesson.json"), 512 * 1024);
  const timed =
    receipt && digest.safeParse(JSON.parse(receipt.toString("utf8")).timedTextSha256).data;
  if (!timed) throw new Problem("No timed transcript. Review the original recording manually.");
  const file = await readBounded(await inside(path, timed + ".txt"), 16 * 1024 * 1024);
  const markdown = await readBounded(await inside(path, "Lesson.md"), 4 * 1024 * 1024);
  if (
    !file ||
    sha256(file) !== timed ||
    sha256(withoutCue(file.toString("utf8"))) !== r.textSha256 ||
    !markdown ||
    sha256(markdown) !== r.markdownSha256
  )
    throw new Problem("Check the frozen lecture and timed captions.");
  const blocks = markdown.toString("utf8").split(/^> .*$/gm);
  const lines: Passage[] = [];
  let index = 0;
  for (const line of file.toString("utf8").split("\n")) {
    const match = /^\[(\d+):(\d\d):(\d\d)(?:[ \t]*[-–—][ \t]*\d+:\d\d:\d\d)?\][ \t]*/.exec(line);
    if (!match) continue;
    const at = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    if (!Number.isSafeInteger(at) || at < (lines.at(-1)?.at ?? 0))
      throw new Problem("Check the order of the timed captions.");
    const speech = line.slice(match[0].length);
    const context =
      blocks[index++]
        ?.replace(/^!.*$|^Quoted paragraphs.*$|^\*\*.*check.*$/gim, "")
        .trim()
        .slice(-480) ?? "";
    if (speech && !speech.startsWith("[No captions"))
      lines.push({ at, speech: speech.slice(0, 1600), context });
  }
  if (!lines.length || lines.length > 4096)
    throw new Problem("Check the timed passages before comparing the lecture.");
  return { lines, speech: withoutCue(file.toString("utf8")) };
}

const common = new Set(
  "this that there their then these where when which with from would should after only first also right okay about here what will going have your just need more some know they want take into very like look over because between other given each them such must same next example question show using some find following solution problem unless lecture week slide note those course second part time come called before suppose definition".split(
    " ",
  ),
);
function words(text: string) {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/\p{L}{4,}/gu) ?? []
  )
    .filter((w) => !common.has(w))
    .map((w) => w.replace(/(?<!s)s$/, ""));
}

export function align(pages: string[], lines: Passage[]) {
  const index = pages.map((text) => words(text));
  const frequency = new Map<string, number>();
  for (const terms of index)
    for (const word of new Set(terms)) frequency.set(word, (frequency.get(word) ?? 0) + 1);
  const speech = lines.map((line) => words(line.speech));
  const matches = index.flatMap((terms, i) => {
    const set = new Set(terms);
    const phrasesOnPage = pairs(terms);
    const scores = speech.map((words, index) => {
      const shared = new Set(words.filter((w) => set.has(w)));
      if (shared.size < 3) return { index, score: 0 };
      const phrases = overlap(words, phrasesOnPage);
      if (!phrases && shared.size < 5) return { index, score: 0 };
      const weight = [...shared].reduce((sum, w) => sum + 1 / Math.sqrt(frequency.get(w)!), 0);
      return { index, score: weight + phrases * 1.5 };
    });
    const best = scores.sort((a, b) => b.score - a.score)[0];
    return best && best.score >= 3 ? [{ ...best, page: i + 1 }] : [];
  });
  const picked: { page: number; at: number; passages: Passage[] }[] = [];
  for (const match of matches.sort((a, b) => b.score - a.score)) {
    const center = lines[match.index]!;
    const next = lines[match.index + 1];
    const at = center.at + (next ? Math.min(10, Math.floor((next.at - center.at) / 2)) : 0);
    if (picked.some((p) => Math.abs(p.at - at) < 30)) continue;
    const passages = lines
      .slice(Math.max(match.index - 1, 0), match.index + 2)
      .filter((l) => Math.abs(l.at - center.at) <= 65);
    picked.push({ page: match.page, at, passages });
    if (picked.length === 5) break;
  }
  return picked.sort((a, b) => a.at - b.at);
}

function visible(text: string) {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/\p{L}{4,}/gu) ?? []
  );
}
function pairs(words: string[]) {
  return new Set(words.slice(1).map((word, i) => words[i] + " " + word));
}
function overlap(words: string[], expected: Set<string>) {
  return [...pairs(words)].filter((term) => expected.has(term)).length;
}
export function supported(page: string, screen: string, context: string) {
  const frame = visible(screen);
  const sparse = frame.length < 4;
  const printed = sparse ? words(page) : visible(page);
  const observed = sparse ? words(context.replace(/\\[a-z]+/gi, "")) : frame;
  const terms = new Set(observed);
  const common = new Set(printed.filter((w) => terms.has(w)));
  const phrases = pairs(observed);
  const adjacent = overlap(printed, phrases);
  if (sparse) return common.size >= 3 && common.size >= terms.size * 0.7 && adjacent >= 2;
  return (
    common.size >= Math.min(8, Math.max(4, terms.size * 0.7)) &&
    common.size >= terms.size / 3 &&
    adjacent >= 3
  );
}

export async function screenText(frame: string) {
  const path = frame + "-large.jpg";
  await exec(
    "ffmpeg",
    [
      "-nostdin",
      "-v",
      "error",
      "-i",
      frame,
      "-vf",
      "scale=1280:-2:flags=lanczos",
      "-frames:v",
      "1",
      "-q:v",
      "2",
      path,
    ],
    options,
  );
  return recognize(path);
}
