export type Cue = { start: number; end: number; text: string };

const timestamp = /((?:\d{2,}:)?[0-5]\d:[0-5]\d[.,]\d{3})/;
const timing = new RegExp(
  "^" + timestamp.source + "[ \t]+-->[ \t]+" + timestamp.source + "(?:[ \t]+\\S+:\\S+)*[ \t]*$",
);
const inlineTimestamp = new RegExp("<" + timestamp.source + ">", "g");
const speaker = /^(?:[-–—]\s+|[\p{L}][\p{L}\p{M} .'-]{0,35}:\s+)/u;
const sentenceEnd = /[.!?。！？]["'”’)]?$/u;
const soundMarker =
  /\[(?:inaudible|unintelligible|indistinct|music|silence|applause|laughter|noise)\]/giu;
const playerText =
  /^(?:skip to (?:main )?content|press esc(?:ape)? to exit full[- ]?screen|no captions available|captions (?:are )?unavailable|(?:this )?video is unavailable)[.!]?$/i;
const entities: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  le: "≤",
  ge: "≥",
  ne: "≠",
  minus: "−",
  times: "×",
  nbsp: " ",
  quot: '"',
  apos: "'",
  lrm: "",
  rlm: "",
};

function seconds(stamp: string): number {
  return stamp
    .replace(",", ".")
    .split(":")
    .reduce((value, part) => value * 60 + Number(part), 0);
}

function validTiming({ start, end }: Cue): boolean {
  return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start;
}

function captionText(text: string): string {
  return text
    .replace(/<v(?:\.[^\s>]+)*[ \t]+([^>\n]+)>/gi, "\n$1: ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(inlineTimestamp, "")
    .replace(/<\/?(?:b|i|u|s|font|c|ruby|rt|lang|v)(?:\.[^\s>]+)*(?:[ \t]+[^>\n]*)?>/gi, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity: string, value: string) => {
      if (!value.startsWith("#")) return Object.hasOwn(entities, value) ? entities[value]! : entity;
      const point =
        value[1]?.toLowerCase() === "x"
          ? Number.parseInt(value.slice(2), 16)
          : Number(value.slice(1));
      return point > 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff)
        ? String.fromCodePoint(point)
        : entity;
    })
    .trim();
}

export function parseCaptions(body: string): Cue[] {
  const blocks = body
    .replace(/^\uFEFF/u, "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .split(/\n(?:[ \t]*\n)+/);
  const vtt = /^WEBVTT(?:[ \t].*)?(?:\n|$)/.test(blocks[0] ?? "");
  if (vtt && blocks.shift()?.includes("-->")) {
    throw new Error("Separate the WebVTT header from the first cue with a blank line.");
  }

  const cues: Cue[] = [];
  for (const [index, block] of blocks.entries()) {
    if (vtt && /^(?:NOTE(?:[ \t]|\n|$)|(?:STYLE|REGION)(?:\n|$))/.test(block)) continue;
    const lines = block.split("\n");
    const timingIndex = lines[0]?.includes("-->") ? 0 : 1;
    const match = timing.exec(lines[timingIndex]?.trim() ?? "");
    const payload = lines.slice(timingIndex + 1);
    const text = captionText(payload.join("\n"));
    if (
      !match?.[1] ||
      !match[2] ||
      !text ||
      payload.some((line) => timing.test(line.trim())) ||
      (!vtt && timingIndex === 1 && !/^\d+$/.test(lines[0] ?? ""))
    ) {
      throw new Error("Repair or replace malformed caption cue " + (index + 1) + ".");
    }
    const cue = { start: seconds(match[1]), end: seconds(match[2]), text };
    if (!validTiming(cue))
      throw new Error("Repair or replace invalid timing in caption cue " + (index + 1) + ".");
    cues.push(cue);
  }
  if (!cues.length) throw new Error("Provide captions containing at least one timed cue.");
  return cues;
}

function clean(text: string): string {
  const lines = text.split(/\r\n?|\n/).map((line) => line.replace(/\s+/gu, " ").trim());
  let result = "";
  for (const line of lines) {
    if (!line || playerText.test(line)) continue;
    result += (result ? (speaker.test(line) ? "\n" : " ") : "") + line;
  }
  return result.replace(/ +([,;.!?。！？])/gu, "$1");
}

function withoutOverlap(previous: Cue, cue: Cue): string {
  const overlapping = cue.start < previous.end;
  if (cue.start > previous.end + 0.25 || (!overlapping && sentenceEnd.test(previous.text)))
    return cue.text;
  const label = cue.text.match(speaker)?.[0] ?? "";
  if (label && (label !== previous.text.match(speaker)?.[0] || !label.includes(":"))) {
    return cue.text;
  }
  if (overlapping && cue.text === previous.text) return "";
  if (cue.text.includes("\n") || previous.text.includes("\n")) return cue.text;
  const before = previous.text.slice(label.length).split(" ");
  const after = cue.text.slice(label.length).split(" ");
  for (let size = Math.min(before.length, after.length, 80); size >= 2; size--) {
    if (size === 2 && (!overlapping || size !== before.length || sentenceEnd.test(previous.text)))
      break;
    const last = after[size - 1] ?? "";
    const mark = last.match(/[,.!?。！？]$/u)?.[0] ?? "";
    const matches = before
      .slice(-size)
      .every(
        (word, index) =>
          word === after[index] ||
          (index === size - 1 && mark !== "" && word === last.slice(0, -1)),
      );
    if (!matches) continue;
    const addition = after.slice(size).join(" ");
    if (last === before.at(-1)) return addition;
    return addition ? mark + " " + addition : mark;
  }
  return cue.text;
}

function repeatedPhrase(text: string): string {
  const words = text.split(" ");
  if (words.length < 12) return text;
  const keys = words.map((word) => word.toLowerCase().replace(/[,.!?。！？]+$/u, ""));
  for (let size = 1; size <= 12; size++) {
    if (words.length < size * 4 || words.length % size !== 0) continue;
    if (keys.every((word, index) => word === keys[index % size])) {
      return words.slice(0, size).join(" ");
    }
  }
  return text;
}

function speechLength(text: string): number {
  return (
    text
      .replace(speaker, "")
      .replace(soundMarker, "")
      .match(/[\p{L}\p{N}]/gu) ?? []
  ).length;
}

export function timeLabel(seconds: number): string {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

export function render(cues: Cue[], duration: number): { text: string; issues: string[] } {
  const issues: string[] = [];
  const usable: Cue[] = [];
  const knownDuration = Number.isFinite(duration) && duration > 0;
  let invalidTiming = false;
  let junk = false;
  for (const cue of cues) {
    if (!validTiming(cue)) {
      invalidTiming = true;
      continue;
    }
    const text = clean(cue.text);
    if (!/[\p{L}\p{N}]/u.test(text) || /^(\p{L})\1{11,}$/u.test(text)) {
      junk = true;
      continue;
    }
    usable.push({ ...cue, text });
  }
  usable.sort((a, b) => a.start - b.start);
  if (!knownDuration) issues.push("Measure the video duration before accepting the transcript.");
  if (invalidTiming) issues.push("Replace cues with missing or invalid timing.");
  if (junk && !usable.length)
    issues.push("Replace caption junk with timed speech from the recording.");

  const paragraphs: string[] = [];
  let paragraph = "";
  let paragraphStart = 0;
  let previous: Cue | undefined;
  let repeatsThrough = 0;
  let loop = false;
  let readable = 0;
  let coverage = 0;
  let coveredUntil = 0;
  let gap = 0;
  let mismatch = false;
  const tolerance = Math.min(10, Math.max(2, duration * 0.02));
  const flush = () => {
    if (paragraph) paragraphs.push("[" + timeLabel(paragraphStart) + "] " + paragraph);
  };

  for (const [index, cue] of usable.entries()) {
    if (knownDuration) {
      if (cue.end > duration + tolerance) mismatch = true;
      if (speechLength(cue.text)) {
        const start = Math.min(cue.start, duration);
        const end = Math.min(cue.end, duration);
        gap = Math.max(gap, start - coveredUntil);
        coverage += Math.max(0, end - Math.max(start, coveredUntil));
        coveredUntil = Math.max(coveredUntil, end);
      }
    }

    if (index < repeatsThrough) {
      previous = cue;
      continue;
    }
    if (cue.text !== previous?.text && speechLength(cue.text)) {
      let next = index + 1;
      while (usable[next]?.text === cue.text) next++;
      if (next - index >= 4 && (usable[next - 1]?.end ?? cue.end) - cue.start >= 10) {
        loop = true;
        repeatsThrough = next;
      }
    }
    const difference = previous ? withoutOverlap(previous, cue) : cue.text;
    const addition = repeatedPhrase(difference);
    if (addition !== difference) loop = true;
    const breakHere =
      previous &&
      (cue.start - previous.end > 3 ||
        ((paragraph.length >= 280 || cue.start - paragraphStart >= 30) &&
          sentenceEnd.test(paragraph)) ||
        cue.start - paragraphStart >= 60 ||
        paragraph.length >= 560 ||
        speaker.test(addition));
    previous = cue;
    if (!addition) continue;

    if (!paragraph || breakHere) {
      flush();
      paragraphStart = cue.start;
      paragraph = addition;
    } else {
      paragraph += (/^[,.;!?。！？]/u.test(addition) ? "" : " ") + addition;
    }
    readable += speechLength(addition);
  }
  flush();

  if (mismatch) issues.push("Check that cue timestamps match the downloaded video duration.");
  if (knownDuration && duration >= 15 && coverage < duration * 0.35) {
    issues.push("Low caption coverage. Check the audio and transcribe missing portions.");
  }
  if (
    knownDuration &&
    Math.max(gap, duration - coveredUntil) >= Math.min(90, Math.max(20, duration * 0.15))
  ) {
    issues.push("Long gap in captions. Review the audio for missing speech.");
  }
  if (loop)
    issues.push(
      "Repeated speech-recognition loop. Compare with the audio and replace the affected captions.",
    );
  if (readable < (knownDuration ? Math.max(2, duration * 0.55) : 2)) {
    issues.push(
      "Too little readable speech. Check for missing or sparse captions and transcribe the audio.",
    );
  }
  return { text: paragraphs.length ? paragraphs.join("\n\n") + "\n" : "", issues };
}
