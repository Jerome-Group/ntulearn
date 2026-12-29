import { isFolder } from "../ntulearn/content.ts";
import { pageIdentity } from "../sync/editions.ts";
import { htmlToMarkdown, withoutEmbedNoteSuffix } from "../sync/markdown.ts";
import type { CourseSnapshot } from "../ntulearn/client.ts";
import { basename, extname } from "node:path";
import type { Site } from "../config.ts";
import { type Entry, checkBytes, MANIFEST, manifestSchema, MAX_MANIFEST } from "../evidence.ts";
import { inside, readBounded, sha256 } from "../sync/files.ts";
import { isPlayerHost, mediaUrl } from "./gallery.ts";
import { Problem } from "../config.ts";

const mediaPageLimit = 16 * 1024 * 1024;

export function embeddedLinks(body: string) {
  const links = new Map<string, { id: string; url: string }>();
  for (const [raw] of body
    .replaceAll("](", " ")
    .replaceAll("&amp;", "&")
    .replace(/\\([_[\]])/g, "$1")
    .matchAll(/https:\/\/[^\s<>"')]+/gi)) {
    const url = mediaUrl(raw);
    if (!url || url.hash) continue;
    const p = url.pathname;
    let id: string | undefined;
    if (url.hostname === "ntulearnv1.ntu.edu.sg" && !url.search) {
      id = p.match(
        /^\/browseandembed\/index\/media\/entryid\/([01]_[a-z0-9]{6,24})(?:\/[a-z0-9_-]+)*\/?$/i,
      )?.[1];
    } else if (isPlayerHost(url)) {
      if (
        [...url.searchParams.keys()].some(
          (key) => !/^(?:iframeembed|playerId|entry_id|wid|flashvars\[[\w.]+\])$/i.test(key),
        )
      )
        continue;
      if (/^\/p\/\d+\/sp\/\d+\/embedIframeJs\/uiconf_id\/\d+\/partner_id\/\d+\/?$/.test(p)) {
        id = url.searchParams.get("entry_id") ?? undefined;
      } else
        id = p.match(
          /^\/html5\/html5lib\/v[\d.]+\/mwEmbedFrame\.php\/p\/\d+\/uiconf_id\/\d+\/entry_id\/([01]_[a-z0-9]{6,24})\/?$/i,
        )?.[1];
    }
    if (id && /^[01]_[a-z0-9]{6,24}$/i.test(id)) links.set(id, { id, url: url.href });
  }
  return [...links.values()];
}

export function retainedCandidates(page: string) {
  const stem = page.slice(0, -extname(page).length);
  const first = stem + ".mp4";
  const suffix = extname(stem);
  return suffix ? [first, stem.slice(0, -suffix.length) + ".mp4"] : [first];
}

export type Provider = "Zoom" | "SharePoint";
type Share = { id: string; url: string; provider: Provider };

export function recordingLinks(body: string) {
  const links = new Map<string, Share>();
  const source = body
    .replaceAll("](", " ")
    .replaceAll("&amp;", "&")
    .replace(/\\([_[\]])/g, "$1");
  for (const [raw] of source.matchAll(
    /https:\/\/(?:ntu-sg\.zoom\.us|entuedu(?:-my)?\.sharepoint\.com)\/[^\s<>"')\\]+/gi,
  )) {
    if (raw.length > 4096 || !URL.canParse(raw)) continue;
    const url = new URL(raw);
    if (url.hash || url.username || url.password || url.port) continue;
    const zoom = url.hostname === "ntu-sg.zoom.us";
    if (zoom) {
      if (!/^\/rec\/(?:share|play)\/[\w.~-]{8,400}$/.test(url.pathname)) continue;
      if (
        [...url.searchParams.keys()].some(
          (k) =>
            !/^(?:startTime|pwd|accessLevel|canPlayFromShare|from|continueMode|oldStyle|componentName|originRequestUrl)$/.test(
              k,
            ),
        )
      )
        continue;
      if (
        url.searchParams
          .getAll("originRequestUrl")
          .some((u) => !/^https:\/\/ntu-sg\.zoom\.us\/rec\/share\/[\w.~-]+$/.test(u))
      )
        continue;
    } else if (
      !/^\/:v:\/[a-z]\/(?:[\w.~-]+\/)*[\w.~-]+$/i.test(url.pathname) ||
      [...url.searchParams.keys()].some((k) => !/^(?:e|csf|web|d)$/.test(k))
    )
      continue;
    const id = (zoom ? "zoom-" : "sharepoint-") + sha256(url.origin + url.pathname).slice(0, 24);
    if (!links.has(id))
      links.set(id, { id, url: url.href, provider: zoom ? "Zoom" : "SharePoint" });
  }
  return [...links.values()];
}

export type Embed = {
  provider?: Provider;
  id: string;
  url: string;
  page: string;
  title: string;
  sourceIdentity: string;
};
export function originOf(entry: Embed, snapshot: CourseSnapshot) {
  const item = snapshot.items.find((x) => pageIdentity(x.id) === entry.sourceIdentity);
  if (!item) return;
  const folders = [];
  const seen = new Set<string>();
  let parent = item.parentId;
  while (parent && parent !== "ROOT") {
    if (seen.has(parent)) throw new Problem("Loop in course folders.");
    seen.add(parent);
    const folder = snapshot.items.find((x) => x.id === parent);
    if (!folder || !isFolder(folder)) return;
    folders.unshift(folder);
    if (item.contentHandler === "resource/x-bb-document") break;
    parent = folder.parentId;
  }
  const title = item.title === "ultraDocumentBody" ? folders.at(-1)?.title : item.title;
  return { item, folders, title: title || entry.title };
}
export async function courseMedia(site: Site, manifestSha256: string) {
  const bytes = await readBounded(await inside(site.destination, MANIFEST), MAX_MANIFEST);
  if (!bytes || sha256(bytes) !== manifestSha256)
    throw new Problem("No matching course manifest for checking embedded recordings.");
  const manifest = manifestSchema.parse(JSON.parse(bytes.toString("utf8")));
  if (manifest.siteId !== site.siteId) throw new Problem("Review the media manifest site.");
  return mediaIn(site, manifest.entries);
}
export async function mediaIn(site: Site, files: Entry[]) {
  const entries = new Map<string, Embed>(),
    references = new Set<string>();
  const issues: string[] = [];
  for (const item of files) {
    const attachment = item.kind === "attachment";
    const extension = extname(item.relativePath);
    if (attachment && !/^\.(?:html?|xhtml)$/i.test(extension)) continue;
    if (attachment && item.bytes > mediaPageLimit) {
      await checkBytes(site.destination, item);
      issues.push(item.relativePath + " · HTML attachment exceeds the media scan limit.");
      continue;
    }
    const data = await readBounded(
      await inside(site.destination, item.relativePath),
      mediaPageLimit,
    );
    if (!data || data.length !== item.bytes || sha256(data) !== item.sha256)
      throw new Problem("The source page changed. Check the embedded references.");
    const raw = data.toString("utf8");
    let rendered = raw;
    if (attachment) {
      try {
        rendered = htmlToMarkdown(raw);
      } catch {
        issues.push(
          item.relativePath + " · Could not read the HTML attachment for media references.",
        );
        continue;
      }
    }
    const content = withoutEmbedNoteSuffix(rendered);
    const title = attachment
      ? basename(item.relativePath, extension).replace(/^\d+\s+/, "")
      : raw
          .split("\n", 1)[0]
          ?.replace(/^#+\s*/, "")
          .trim() || item.relativePath;
    for (const entry of [...embeddedLinks(content), ...recordingLinks(content)]) {
      if (attachment && entries.has(entry.id)) continue;
      entries.set(entry.id, {
        ...entry,
        page: item.relativePath,
        title,
        sourceIdentity: item.sourceIdentity,
      });
    }
    for (const match of content.matchAll(
      /https:\/\/(?:(?:www\.)?youtube(?:-nocookie)?\.com\/(?:watch\?v=|embed\/)|youtu\.be\/)([\w-]{11})/g,
    ))
      references.add(match[1]!);
  }
  return { entries: [...entries.values()], references: references.size, issues, files };
}
