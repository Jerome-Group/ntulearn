import { play } from "./playback.ts";
import { randomUUID } from "node:crypto";
import { link, mkdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Frame, Locator } from "playwright";
import { missing, Problem, type Site } from "../config.ts";
import { SessionRequired } from "../ntulearn/session.ts";
import { isSignInUrl, parseUrl } from "../ntulearn/urls.ts";
import { inside, inspectFile, readBounded, writeAtomic } from "../sync/files.ts";
import type { Provider } from "./embeds.ts";
import { type Card, cardId, mediaUrl } from "./gallery.ts";
import { mediaDirectory, saveText, type Video } from "./library.ts";
import { probe, providerText, timedWords } from "./speech.ts";
import { session } from "./session.ts";
import { parseCaptions, render } from "./text.ts";

export function cardDuration(value: string) {
  const match = value.match(/(?:^|\n)\s*(?:(\d{1,3}):)?([0-5]\d):([0-5]\d)\s*(?:\n|$)/);
  if (!match) return;
  return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

export function sessionDay(title: string, byline: string) {
  const name = title.match(/^\d{2}S[12]-[\w-]+-(mon|tue|wed|thu|fri|sat|sun)$/i)?.[1];
  if (!name || !/^\d{1,2} [a-z]+, \d{4}$/i.test(byline)) return;
  const time = Date.parse(byline + " UTC");
  if (!Number.isFinite(time)) return;
  const d = new Date(time);
  return d.toUTCString().slice(0, 3).toLowerCase() === name.toLowerCase()
    ? d.toISOString().slice(0, 10)
    : undefined;
}

export function attachmentType(name: string, id: string) {
  const type = name
    .trim()
    .toLowerCase()
    .match(/\.(txt|json|vtt|srt|mp4|m4v|mov|webm)$/)?.[1];
  if (!type) return;
  const identity = name.match(/\b[01]_[a-z0-9]{6,24}\b/i)?.[0];
  if (identity && identity !== id) return;
  if ((type === "txt" || type === "json") && !identity && !/caption|transcript|subtitl/i.test(name))
    return;
  return type;
}

const videoType = /^(?:mp4|m4v|mov|webm)$/;
type Asset = { type: string; digest: string; bytes: number; path: string };
export type Capture = {
  id: string;
  title: string;
  duration?: number;
  byline?: string;
  available?: string;
  date: string | null;
  week: number | null;
  purpose: string | null;
  candidateDay?: string;
  notes: string;
  played: boolean;
  streams: number;
  assets: Asset[];
  issues: string[];
  textPath?: string;
  textIssues?: string[];
  video?: Video;
  excluded?: { path: string; reason: string };
};

export function videoOption(frame: Frame, share = false) {
  const name = share
    ? /^download(?: (?:video|original|source|mp4|recording))?$/i
    : /^download (?:video|original|source|mp4|recording)$/i;
  return frame
    .getByRole("button", { name })
    .or(frame.getByRole("link", { name }))
    .or(frame.getByRole("menuitem", { name }))
    .filter({ visible: true });
}

export function downloadUrlAllowed(url: URL, provider?: Provider) {
  if (url.protocol !== "https:" || url.port || url.username || url.password) return false;
  if (provider === "Zoom") return /^(?:[\w-]+\.)?zoom\.us$/.test(url.hostname);
  if (provider === "SharePoint") return /^entuedu(?:-my)?\.sharepoint\.com$/.test(url.hostname);
  return !!mediaUrl(url.href);
}

export async function download(
  control: Locator,
  site: Site,
  folder: string,
  type: string,
  length?: number,
  provider?: Provider,
): Promise<Asset> {
  const href = await control.getAttribute("href");
  const base = await control.evaluate((a) => a.baseURI);
  if (href && href !== "#" && !downloadUrlAllowed(new URL(href, base), provider))
    throw new Problem("Unsupported attachment host.");
  const pending = control
    .page()
    .waitForEvent("download", { timeout: 20000 })
    .catch(() => null);
  await control.click({ timeout: 6000 });
  const item = await pending;
  if (!item) throw new Problem("The offered download did not start.");
  const temp = join(folder, ".download-" + randomUUID() + "." + type);
  try {
    if (!downloadUrlAllowed(new URL(item.url()), provider))
      throw new Problem("The provider redirected the download to an unrecognized host.");
    await item.saveAs(temp);
    const info = await inspectFile(temp);
    if (!info?.bytes) throw new Problem("Empty download.");
    if (videoType.test(type)) await probe(temp, length);
    else {
      const data = (await readBounded(temp, 32 * 1024 * 1024))?.toString("utf8");
      if (!data || /^\s*<(?:html|!doctype|form)/i.test(data) || data.includes("\u0000"))
        throw new Problem("Invalid transcript attachment.");
      if (type === "json") JSON.parse(data);
    }
    const name = info.sha256 + "." + type,
      path = await inside(folder, name);
    const previous = await inspectFile(path);
    if (previous && previous.sha256 !== info.sha256)
      throw new Problem("Changed downloaded file. Keep the local edit.");
    if (!previous) await link(temp, path);
    if ((await inspectFile(path))?.sha256 !== info.sha256)
      throw new Problem("Download verification failed.");
    return {
      type,
      digest: info.sha256,
      bytes: info.bytes,
      path: path.slice(site.destination.length + 1),
    };
  } finally {
    await item.delete().catch(() => {});
    await unlink(temp).catch(missing);
  }
}

async function capture(frame: Frame, card: Card, site: Site): Promise<Capture> {
  const url = card.detail && mediaUrl(card.detail);
  if (
    !url ||
    url.origin !== new URL(frame.url()).origin ||
    cardId(url) !== card.id ||
    !url.pathname.startsWith("/media/")
  )
    throw new Problem("No matching gallery detail link.");
  const response = await frame.goto(url.href, { waitUntil: "domcontentloaded", timeout: 30000 });
  const landed = parseUrl(frame.url());
  if (isSignInUrl(landed)) throw new SessionRequired();
  if (
    !landed ||
    !response?.ok() ||
    landed.origin !== url.origin ||
    landed.pathname !== url.pathname ||
    cardId(landed) !== card.id
  )
    throw new Problem("The gallery detail page is unavailable.");
  const heading = frame
    .locator("h1.entryTitle,h1[data-entry-id]")
    .filter({ visible: true })
    .first();
  const title = (await heading.innerText({ timeout: 10000 })).replace(/\s+/g, " ").trim();
  if (!title || /^[\d:/ ]+$/.test(title) || /access denied/i.test(title))
    throw new Problem("No confirmed recording heading.");
  const body = await frame.locator("body").innerText({ timeout: 4000 });
  const byline = body.match(/^From\s+.+?(\d{1,2} [A-Za-z]+, \d{4})\s*$/m)?.[1];
  const available = body.match(/AVAILABLE TO VIEW\s*From:\s*([^\n]+)/i)?.[1]?.slice(0, 75);
  const candidateDay = byline && sessionDay(title, byline);
  const info = session({ title, weekStarts: site.weekStarts });
  const entry: Capture = {
    id: card.id,
    title,
    byline,
    available,
    candidateDay,
    ...info,
    duration: cardDuration(card.metadata),
    played: false,
    streams: 0,
    assets: [],
    issues: [],
  };
  const folder = await inside(site.destination, join(mediaDirectory, card.id));
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const tabs = frame.locator("button,a,[role=tab]").filter({ visible: true });
  const attach = tabs.filter({ hasText: /^\s*attachments\s*$/i }).first();
  const playback = await play(frame);
  if (
    playback.played &&
    entry.duration &&
    playback.duration &&
    Math.abs(playback.duration - entry.duration) > 4
  )
    entry.issues.push("Player and gallery durations disagree.");
  Object.assign(entry, playback);
  if (!entry.played) entry.issues.push("Online playback unconfirmed.");
  const add = async (control: Locator, type: string) => {
    try {
      entry.assets.push(await download(control, site, folder, type, entry.duration));
    } catch (error) {
      entry.issues.push(
        error instanceof Problem ? error.message : "Could not finish the " + type + " download.",
      );
    }
  };
  const menu = tabs.filter({ hasText: /^\s*actions\s*$/i }).first();
  if (await menu.isVisible()) await menu.click({ timeout: 4000 });
  const offered = frame.locator("button,a,[role=button],[role=menuitem]").filter({ visible: true });
  const buttons = await offered.evaluateAll((els) =>
    els
      .map((el) =>
        (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").trim(),
      )
      .filter((x) => /^download\b/i.test(x)),
  );
  const direct = videoOption(frame);
  if (buttons.length && (await direct.count()) === 1) await add(direct, "mp4");
  if ((await menu.isVisible()) && (await menu.getAttribute("aria-expanded")) === "true")
    await menu.click({ timeout: 3000 });
  const downloadTab = tabs.filter({ hasText: /^\s*downloads?\s*$/i }).first();
  if (!entry.assets.length && (await downloadTab.isVisible())) {
    await downloadTab.click({ timeout: 5000 });
    const source = frame
      .locator("tr")
      .filter({ visible: true, hasText: /\b(?:source|original|mp4)\b/i })
      .locator(
        'a[download],a[title*="Download" i],button[title*="Download" i],button[aria-label*="Download" i]',
      )
      .filter({ visible: true })
      .first();
    if (await source.isVisible()) await add(source, "mp4");
    else entry.issues.push("Inspect the provider download choices.");
  } else if (!entry.assets.length && buttons.length)
    entry.issues.push("Inspect the additional download control.");
  if (await attach.isVisible()) {
    await attach.click({ timeout: 6000 });
    const links = frame
      .locator('a.js-download-attachment-link, [role=tabpanel] a[title^="Download" i]')
      .filter({ visible: true });
    await links
      .first()
      .waitFor({ timeout: 6000 })
      .catch(() => {});
    for (const control of await links.all()) {
      const name = (await control.getAttribute("title")) ?? "";
      const type = attachmentType(name, card.id);
      if (type) await add(control, type);
    }
  }
  const asset = entry.assets.find((a) => videoType.test(a.type));
  const transcript = ["vtt", "srt", "txt"]
    .map((type) => entry.assets.find((a) => a.type === type))
    .find((a) => a);
  if (!asset) entry.issues.push("No downloadable video was obtained from this page.");
  if (transcript && entry.duration) {
    try {
      const data = (await readBounded(
        await inside(site.destination, transcript.path),
        16 * 1024 * 1024,
      ))!.toString("utf8");
      const timing = entry.assets.find((a) => a.type === "json");
      let cleaned;
      if (transcript.type === "txt" && timing) {
        const raw = await readBounded(
          await inside(site.destination, timing.path),
          32 * 1024 * 1024,
        );
        cleaned = timedWords(data, JSON.parse(raw!.toString("utf8")), entry.duration);
      } else
        cleaned =
          transcript.type === "txt"
            ? providerText(data, entry.duration)
            : render(parseCaptions(data), entry.duration);
      entry.textIssues = cleaned.issues;
      if (
        cleaned.text &&
        !cleaned.issues.some((i) => /sparse|repetitive|loop|punctuation|exceed/i.test(i))
      )
        entry.textPath = (await saveText(folder, cleaned.text)).textPath;
      entry.issues.push(...cleaned.issues);
    } catch {
      entry.textIssues = ["Review the downloaded captions."];
      entry.issues.push(...entry.textIssues);
    }
  } else if (!transcript) entry.issues.push("No captions or transcript offered for download.");
  if (asset) {
    entry.video = {
      id: card.id,
      path: asset.path,
      title,
      context: "",
      duration: entry.duration,
      captions: transcript?.path,
      timings: entry.assets.find((a) => a.type === "json")?.path,
    };
  }
  await writeAtomic(await inside(folder, "entry.json"), JSON.stringify(entry, null, 2) + "\n");
  return entry;
}

export async function visitCards(
  frame: Frame,
  cards: Card[],
  site: Site,
  accept: (id: string, result: Capture | string) => void,
) {
  for (const card of cards) {
    let result: Capture | string;
    try {
      result = await capture(frame, card, site);
    } catch (error) {
      if (error instanceof SessionRequired) throw error;
      result = error instanceof Problem ? error.message : "Could not inspect this recording.";
    }
    accept(card.id, result);
  }
}
