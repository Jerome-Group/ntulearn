import { pathToFileURL } from "node:url";
import { basename, dirname, join, relative } from "node:path";
import { type Config, Problem, ready, type Site } from "../config.ts";
import { inside, readBounded, publish, sha256, writeAtomic } from "../sync/files.ts";
import { type Check, noteChecks } from "../notes/report.ts";
import { selected } from "../notes/sources.ts";
import type { MediaResult } from "./acquire.ts";
import {
  allPairs,
  mediaDirectory,
  readReport,
  relativeMediaPath,
  saveText,
  type Recording,
  type Report,
  type Video,
  verifyPairs,
} from "./library.ts";
import type { Capture } from "./provider.ts";
import { withoutCue } from "./visual.ts";

const filename = "Recordings.html";
const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export function localHref(root: string, path: string) {
  const name = relative(root, path);
  if (!name || name === ".." || name.startsWith("../") || name.includes("\\"))
    throw new Problem("A link leaves the private library.");
  return "./" + name.split("/").map(encodeURIComponent).join("/");
}
const link = (root: string, path: string, title: string) =>
  '<a href="' + localHref(root, path) + '">' + escape(title) + "</a>";
const row = (title: string, info: string, actions: string) =>
  "<li><div><b>" +
  escape(title) +
  "</b><small>" +
  escape(info) +
  "</small></div><div>" +
  actions +
  "</div></li>";
const section = (label: string, content: string[]) =>
  content.length
    ? "<h2>" +
      escape(label) +
      " <span>" +
      content.length +
      "</span></h2><ul>" +
      content.join("") +
      "</ul>"
    : "";

const mark = (body: string) => "<!-- NTULearn " + sha256(body) + " -->\n" + body;

async function readIndex(path: string) {
  const data = await readBounded(path, 16 * 1024 * 1024);
  if (!data) return null;
  const text = data.toString("utf8");
  if (text !== mark(text.slice(text.indexOf("\n") + 1)))
    throw new Problem("Preserve the edited copy of Recordings.html before rebuilding the index.");
  return text;
}

export async function view(root: string, title: string, body: string) {
  const path = await inside(root, filename);
  const previous = await readIndex(path);
  const html = mark(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\"><title>" +
      escape(title) +
      "</title><style>" +
      "body{font:16px/1.45 -apple-system,BlinkMacSystemFont,sans-serif;color:#1d3030;background:#f6f6f0;margin:0}main{max-width:60rem;padding:4vw;margin:auto}header,a{color:#056650}header{font-weight:700;text-transform:uppercase;letter-spacing:.12em;font-size:.76rem}h1{font:2.6rem Georgia;margin:.5rem 0}h2{font-size:1.16rem;margin:2em 0 .25em}ul{padding:0}li{display:flex;justify-content:space-between;align-items:center;gap:.85em;padding:1em 0;border-top:1px solid #cad4ce;overflow-wrap:anywhere}li div:last-child{flex:none}a{font-weight:600;text-underline-offset:.2em}a+a{margin-left:1em}small,span,summary{color:#48605b}small{display:block;margin-top:.25em}span{margin-left:.4em}summary{cursor:pointer}p{max-width:67ch}@media(max-width:560px){li{display:block}li div+div{margin-top:.7rem}}" +
      "</style><main><header>NTULearn · Private library</header><h1>" +
      escape(title) +
      "</h1>" +
      body +
      "</main></html>\n",
  );
  if (previous !== html) await writeAtomic(path, html);
  return path;
}

async function linkedPair(site: Site, r: Recording) {
  const label = [
    r.week ? "Week " + r.week : "Week unknown",
    r.dateBasis
      ? r.date + " (teaching Monday, recording date unknown)"
      : r.date || "Session date unknown",
    r.purpose,
  ]
    .filter(Boolean)
    .join(" · ");

  const root = site.destination;
  const visual = !!r.markdownPath;
  const path = await inside(root, relativeMediaPath(site, r.markdownPath ?? r.textPath));
  const text = await readBounded(path, 16 * 1024 * 1024);
  if (!text || sha256(text) !== (r.markdownSha256 ?? r.textSha256))
    throw new Problem("Transcript changed before indexing.");
  const movie = await inside(root, relativeMediaPath(site, r.videoPath));
  const video = pathToFileURL(movie).href.replaceAll("(", "%28").replaceAll(")", "%29");
  const body = visual
    ? "# " +
      escape(site.key + " · " + r.title).replace(/[\[\]\\*_\x60]/g, "\\$&") +
      "\n\n" +
      escape(label) +
      "\n\n[Play local video](" +
      video +
      ")\n\n" +
      text.toString("utf8")
    : site.key +
      " · " +
      r.title +
      "\n" +
      label +
      "\nVideo: " +
      pathToFileURL(movie).href +
      "\n\n" +
      withoutCue(text.toString("utf8"));
  const name = join(
    mediaDirectory,
    r.videoSha256,
    "Transcript " + sha256(body).slice(0, 16) + (visual ? ".md" : ".txt"),
  );
  const target = await inside(root, name);
  return {
    target,
    body,
    html: row(
      r.title,
      label,
      link(root, r.videoPath, "Video") + link(root, target, visual ? "Markdown" : "Text"),
    ),
  };
}

export async function verifyPublished(site: Site, report: Report, library: string | null = null) {
  const count = await verifyPairs(site, report);
  if (!count && (report.status === "refused" || report.status === "failed")) return count;
  const path = await inside(site.destination, filename);
  if (library) {
    const nav = await readIndex(await inside(library, filename));
    if (!nav?.includes(link(library, path, "Recordings")))
      throw new Problem("Missing course link in the library index. Repeat the pull.");
  }
  const index = await readIndex(path);
  if (!index) throw new Problem("Missing Recordings.html. Repeat the pull.");
  for (const item of allPairs(report)) {
    const pair = await linkedPair(site, item);
    const expected = Buffer.from(pair.body);
    const text = await readBounded(pair.target, expected.length);
    if (!index.includes(pair.html) || !text?.equals(expected))
      throw new Problem(
        "Check the video and transcript linked from Recordings.html. Preserve edits before repeating the pull.",
      );
  }
  return count;
}

async function captionPreview(site: Site, path: string) {
  const source = await inside(site.destination, relativeMediaPath(site, path));
  const caption = await readBounded(source, 16 * 1024 * 1024);
  if (!caption || basename(source) !== sha256(caption) + ".txt")
    throw new Problem("Provider captions changed before indexing.");
  const text = caption.toString("utf8");
  const reading = withoutCue(text);
  return reading === text ? source : (await saveText(dirname(source), reading)).textPath;
}

export async function offeringIndex(
  site: Site,
  report: Report,
  metrics: MediaResult,
  players: Map<string, Capture | string>,
  shownPlayers: Set<string>,
  standalone: Video[] = [],
) {
  const root = site.destination;
  const local = [];
  for (const r of allPairs(report)) {
    const pair = await linkedPair(site, r);
    await publish(pair.target, pair.body);
    local.push(pair.html);
  }
  for (const file of standalone)
    local.push(row(file.title, "Video only", link(root, join(root, file.path), "Video")));
  const other = [],
    excluded = [];
  for (const [id, r] of players) {
    if (shownPlayers.has(id) || allPairs(report).some((pair) => pair.id === id)) continue;
    if (typeof r === "string") {
      other.push(row(id, r, ""));
      continue;
    }
    if (r.excluded) {
      excluded.push(
        row(r.title, r.excluded.reason, link(root, join(root, r.excluded.path), "Video")),
      );
      continue;
    }
    const info = [
      id,
      r.date,
      r.duration && Math.round(r.duration / 60) + " min",
      r.played ? "Online playback checked" : "Playback unconfirmed",
      r.textIssues?.length
        ? "Check captions"
        : r.textPath
          ? "Provider captions"
          : "No usable captions",
    ]
      .filter(Boolean)
      .join(" · ");
    const action = r.textPath ? link(root, await captionPreview(site, r.textPath), "Text") : "";
    other.push(row(r.title, info, action));
  }
  await view(
    root,
    site.key,
    "<p>Gallery " +
      escape(metrics.gallery) +
      " · " +
      metrics.listed +
      " gallery entries · " +
      metrics.embeds +
      " embeds · " +
      metrics.shares +
      " recording shares · " +
      metrics.external +
      " external video references</p>" +
      section("Local recordings", local) +
      section("Still missing a local pair", other) +
      section("Captures without a class", excluded) +
      (report.errors.length
        ? "<details><summary>Review " +
          report.errors.length +
          " issues</summary>" +
          report.errors.map((s) => "<p>" + escape(s) + "</p>").join("") +
          "</details>"
        : ""),
  );
}

async function reviewLink(root: string, site: Site, report: Report, c: Check) {
  const r = report.recordings.find(
    (r) =>
      r.videoSha256 === c.videoSha256 &&
      r.markdownSha256 === c.lessonSha256 &&
      r.textSha256 === c.textSha256,
  );
  const path = await inside(site.destination, c.reviewPath);
  const review = await readBounded(path, 128 * 1024);
  if (c.target !== site.module || !r || !review || sha256(review) !== c.reviewSha256)
    throw new Problem(
      "Check the local lecture comparison. Preserve edits and repeat review-notes.",
    );
  const lesson = await inside(site.destination, c.lessonPath);
  const video = await inside(site.destination, relativeMediaPath(site, r.videoPath));
  const title = /^# (.{1,80})$/m.exec(review.toString("utf8"))?.[1] ?? "Lecture notes";
  const pages = (c.pages.length === 1 ? "Page " : "Pages ") + c.pages.join(", ");
  return row(
    site.key + " · " + r.title,
    title + " · " + pages + " · PDF " + c.sourceSha256.slice(0, 8),
    link(root, video, "Video") + link(root, lesson, "Lesson") + link(root, path, "Check"),
  );
}

export async function verifyReviews(config: Config, site: Site, report: Report) {
  if (!selected(config, site)) return;
  const checks = (await noteChecks(config)).filter((c) => c.siteId === site.siteId);
  if (!checks.length) return;
  const root = config.libraryRoot!;
  const nav = await readIndex(await inside(root, filename));
  for (const c of checks)
    if (!nav?.includes(await reviewLink(root, site, report, c)))
      throw new Problem("Rebuild the local comparison links with review-notes.");
}

export async function libraryIndex(config: Config) {
  const root = config.libraryRoot!;
  const groups = new Map<string, string[]>();
  const reviews: string[] = [];
  const checks = config.lectureSources ? await noteChecks(config).catch(() => []) : [];
  for (const site of config.courses) {
    const term = relative(root, site.destination).split("/").slice(0, -1).join(" · ") || "Other";
    const rows = groups.get(term) ?? [];
    groups.set(term, rows);
    try {
      if (!(await ready(config, site))) {
        rows.push(row(site.key, "Folder unavailable", ""));
        continue;
      }
      const report = await readReport(site);
      if (report && selected(config, site)) {
        const visible = new Set<string>();
        for (const c of checks.filter((c) => c.siteId === site.siteId)) {
          const item = await reviewLink(root, site, report, c).catch(() => null);
          if (item) visible.add(item);
        }
        reviews.push(...visible);
      }
      const available =
        report && (await readBounded(await inside(site.destination, filename), 16 * 1024 * 1024));
      const info = report
        ? report.status === "refused"
          ? "Access refused"
          : allPairs(report).length + " local pairs · " + report.status
        : "No media check yet";
      rows.push(
        row(
          site.key,
          info,
          (available ? link(root, join(site.destination, filename), "Recordings") : "") +
            link(root, site.destination + "/", "Folder"),
        ),
      );
    } catch {
      rows.push(row(site.key, "Review the recording report", ""));
    }
  }
  return view(
    root,
    "Recordings",
    "<p>Open a course to play its local recordings and read transcripts. Online-only entries remain listed so you can see what is missing.</p>" +
      section("Lecture note checks", reviews) +
      [...groups]
        .sort(([a], [b]) => b.localeCompare(a))
        .map(([title, rows]) => section(title, rows))
        .join(""),
  );
}
