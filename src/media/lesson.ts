import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import katex from "katex";
import { z } from "zod";
import { Problem } from "../config.ts";
import { digest } from "../evidence.ts";
import { inside, readBounded, sha256 } from "../sync/files.ts";

const assetSchema = z.object({ name: z.string(), path: z.string(), sha256: digest });
export const lessonFields = {
  markdownPath: z.string().optional(),
  markdownSha256: digest.optional(),
  assets: z.array(assetSchema).optional(),
};

type Asset = z.infer<typeof assetSchema>;
type LessonRecord = {
  videoSha256: string;
  markdownPath?: string;
  markdownSha256?: string;
  assets?: Asset[];
};

const bodyLimit = 4 * 1024 * 1024;
const imageLimit = 8 * 1024 * 1024;
const imageCount = 300;
const imageLine = /^!\[([^[\]\\]+)\]\(\.\/assets\/([a-f0-9]{64}\.(?:png|jpg))\)$/;
const html =
  /<(?:[!?/]|[a-z][\w:-]*(?:\s+[a-z_:][\w:.-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s<>'"=]+))?)*\s*\/?>)/i;
const links = /\][([]|\[\[|^[ \t]*(?:(?:>|[-+*]|\d+[.)])[ \t]*)*\[[^\]\r\n]+\]:/m;
const url =
  /\b(?:[a-z][a-z\d+.-]{0,63}:[/\\]{2}|(?:https?|ftp|file|data|javascript|vbscript|mailto|blob|tel|sms|about):(?=\S)|www\.|\w[\w.+-]{0,63}@[\w.-]{1,255}\.[a-z]{2,})|(?:^|[\s(<])\/\/[\w.]/i;
const unsafeTeX =
  /\\(?:href|url|html[a-z]*|input|include(?:graphics|only)?|(?:g|x|e)?def|(?:immediate|openin|openout|closein|closeout|read|write|special|usepackage|documentclass|require|class|style|cssId|unicode|catcode|csname|let|futurelet|(?:re)?newcommand|(?:re)?newenvironment|Declare[a-z]*))(?![a-z])|\^\^/i;

function checkMath(body: string) {
  const tokens = /\x60[^\x60\n]*\x60|\\\$|\$\$([\s\S]*?)(?<!\\)\$\$|\$((?:\\\$|[^$\n])+?)\$|\$/g;
  for (const match of body.matchAll(tokens)) {
    if (!match[0].startsWith("$")) continue;
    const expression = match[1] ?? match[2];
    if (!expression?.trim()) throw new Problem("Check the math delimiters in the lesson.");
    try {
      katex.renderToString(expression, {
        displayMode: match[1] !== undefined,
        throwOnError: true,
        output: "mathml",
        strict: false,
        trust: false,
      });
    } catch {
      throw new Problem("Check the lesson for invalid TeX.");
    }
  }
}

export function checkBody(body: string, names: string[]): void {
  const missing = new Set(names);
  if (missing.size !== names.length || names.length > imageCount)
    throw new Problem("Remove duplicate lesson images and keep at most 300.");
  if (!body.trim()) throw new Problem("Lesson body is empty. Add the lesson text.");
  if (Buffer.byteLength(body) > bodyLimit)
    throw new Problem("Keep the lesson within 4 MiB of readable Markdown.");
  if (!body.isWellFormed() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(body))
    throw new Problem("Check the lesson for control characters or invalid Unicode.");
  const withoutTypes = body.replace(/\x60[^\x60\n]*\x60/g, (code) =>
    code.replace(/<(?:dbl|fct|chr|int|lgl|ord|dttm|date|list|time|num|NA)>/g, ""),
  );
  if (html.test(withoutTypes)) throw new Problem("Remove raw HTML from the lesson.");
  if (url.test(body)) throw new Problem("Remove URLs from the lesson.");
  if (unsafeTeX.test(body)) throw new Problem("Remove unsafe TeX commands from the lesson.");
  if (/^\s*(?:\x60{3,}|~{3,})/m.test(body))
    throw new Problem("Remove fenced code blocks from the lesson.");

  const prose = body.replace(/^.*!\[.*$/gm, (line) => {
    const image = imageLine.exec(line);
    if (!image?.[1]?.trim() || !image[2] || !missing.delete(image[2]))
      throw new Problem("Use each listed lesson image once on its own line with alt text.");
    return "";
  });
  checkMath(prose);
  if (links.test(prose)) throw new Problem("Remove links from the lesson.");
  if (missing.size) throw new Problem("Use every listed lesson image in the lesson body.");
}

function plausibleSize(width: number, height: number): boolean {
  return (
    width > 0 && height > 0 && width <= 16384 && height <= 16384 && width * height <= 64_000_000
  );
}

const pngMagic = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const pngEnd = Buffer.from("0000000049454e44ae426082", "hex");

function plausibleImage(name: string, bytes: Buffer): boolean {
  if (name.endsWith(".png"))
    return (
      bytes.length >= 45 &&
      bytes.subarray(0, pngMagic.length).equals(pngMagic) &&
      bytes.subarray(-pngEnd.length).equals(pngEnd) &&
      plausibleSize(bytes.readUInt32BE(16), bytes.readUInt32BE(20))
    );

  if (
    bytes.length < 14 ||
    bytes.readUInt16BE(0) !== 0xffd8 ||
    bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
  )
    return false;
  for (let offset = 2; offset + 4 < bytes.length;) {
    if (bytes[offset++] !== 0xff) return false;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === undefined || marker === 0xda || offset + 2 > bytes.length) return false;
    const size = bytes.readUInt16BE(offset);
    if (size < 2 || offset + size > bytes.length - 2) return false;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return (
        size >= 8 && plausibleSize(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3))
      );
    offset += size;
  }
  return false;
}

async function readEvidence(
  root: string,
  local: string,
  path: string,
  hash: string,
  limit: number,
  label: string,
): Promise<Buffer> {
  if (path !== join(root, local)) throw new Problem("Check the expected " + label + " path.");
  let bytes: Buffer | null;
  try {
    bytes = await readBounded(await inside(root, local), limit);
  } catch {
    throw new Problem(
      "Check that the " + label + " is a readable file within its size limit and has no symlinks.",
    );
  }
  if (!bytes || sha256(bytes) !== hash)
    throw new Problem("The " + label + " is missing or changed.");
  return bytes;
}

export async function verifyLesson(root: string, record: LessonRecord): Promise<void> {
  const { videoSha256, markdownPath, markdownSha256, assets } = record;
  if (markdownPath === undefined && markdownSha256 === undefined && assets === undefined) return;
  if (!markdownPath || !markdownSha256 || !assets || assets.length > imageCount)
    throw new Problem("Provide the complete lesson manifest with at most 300 images.");
  if (videoSha256.length !== 64 || !digest.safeParse(videoSha256).success)
    throw new Problem("Check the recording digest in the lesson manifest.");
  if (
    (await realpath(root).catch(() => null)) !== root ||
    !(await lstat(root).catch(() => null))?.isDirectory()
  )
    throw new Problem("Use the real offering directory for lesson files.");

  const folder = join("Recordings", videoSha256);
  const markdown = await readEvidence(
    root,
    join(folder, "Lesson.md"),
    markdownPath,
    markdownSha256,
    bodyLimit,
    "lesson Markdown",
  );
  let body: string;
  try {
    body = new TextDecoder("utf-8", { fatal: true }).decode(markdown);
  } catch {
    throw new Problem("Save the lesson as valid UTF-8 Markdown.");
  }
  for (const { name, sha256: hash } of assets) {
    if (
      hash.length !== 64 ||
      !digest.safeParse(hash).success ||
      (name !== hash + ".png" && name !== hash + ".jpg")
    )
      throw new Problem("Name each lesson image with its SHA-256 and .png or .jpg.");
  }
  checkBody(
    body,
    assets.map(({ name }) => name),
  );
  for (const { name, path, sha256: hash } of assets) {
    const bytes = await readEvidence(
      root,
      join(folder, "assets", name),
      path,
      hash,
      imageLimit,
      "lesson image",
    );
    if (!plausibleImage(name, bytes))
      throw new Problem("Use a PNG or JPEG with valid image dimensions.");
  }
}
