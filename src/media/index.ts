import { pathToFileURL } from "node:url";
import { join, relative } from "node:path";
import { type Config, Problem, ready, type Site } from "../config.ts";
import { inside, readBounded, publish, sha256, writeAtomic } from "../sync/files.ts";
import type { MediaResult } from "./acquire.ts";
import {
  mediaDirectory,
  readReport,
  relativeMediaPath,
  type Recording,
  type Report,
} from "./library.ts";
import type { Capture } from "./provider.ts";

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

export async function view(root: string, title: string, body: string) {
  const path = await inside(root, filename);
  const data = await readBounded(path, 16 * 1024 * 1024);
  const previous = data?.toString("utf8");
  const mark = (body: string) => "<!-- NTULearn " + sha256(body) + " -->\n" + body;
  if (previous && previous !== mark(previous.slice(previous.indexOf("\n") + 1)))
    throw new Problem("Preserve the edited copy of Recordings.html before rebuilding the index.");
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

async function linkedText(site: Site, r: Recording, label: string) {
  const root = site.destination;
  const path = await inside(root, relativeMediaPath(site, r.textPath));
  const text = await readBounded(path, 16 * 1024 * 1024);
  if (!text || sha256(text) !== r.textSha256)
    throw new Problem("Transcript changed before indexing.");
  const movie = await inside(root, relativeMediaPath(site, r.videoPath));
  const body =
    site.key +
    " · " +
    r.title +
    "\n" +
    label +
    "\nVideo: " +
    pathToFileURL(movie).href +
    "\n\n" +
    text.toString("utf8");
  const name = join(
    mediaDirectory,
    r.videoSha256,
    "Transcript " + sha256(body).slice(0, 16) + ".txt",
  );
  const target = await inside(root, name);
  await publish(target, body);
  return target;
}

export async function offeringIndex(
  site: Site,
  report: Report,
  metrics: MediaResult,
  players: Map<string, Capture | string>,
  paired: Set<string>,
) {
  const root = site.destination;
  const pairs = [];
  for (const r of report.recordings) {
    const label = [
      r.week ? "Week " + r.week : "Week unknown",
      r.date || "Session date unknown",
      r.purpose,
    ]
      .filter(Boolean)
      .join(" · ");
    pairs.push(
      row(
        r.title,
        label,
        link(root, r.videoPath, "Video") + link(root, await linkedText(site, r, label), "Text"),
      ),
    );
  }
  const other = [],
    excluded = [];
  for (const [id, r] of players) {
    if (paired.has(id) || report.recordings.some((pair) => pair.id === id)) continue;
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
    const action = r.textPath ? link(root, r.textPath, "Text") : "";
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
      section("Local recordings", pairs) +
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

export async function libraryIndex(config: Config) {
  const root = config.libraryRoot!;
  const groups = new Map<string, string[]>();
  for (const site of config.courses) {
    const term = relative(root, site.destination).split("/").slice(0, -1).join(" · ") || "Other";
    const rows = groups.get(term) ?? [];
    groups.set(term, rows);
    if (!(await ready(config, site))) {
      rows.push(row(site.key, "Folder unavailable", ""));
      continue;
    }
    try {
      const report = await readReport(site);
      const available =
        report && (await readBounded(await inside(site.destination, filename), 16 * 1024 * 1024));
      const info = report
        ? report.status === "refused"
          ? "Access refused"
          : report.recordings.length + " local pairs · " + report.status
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
      [...groups]
        .sort(([a], [b]) => b.localeCompare(a))
        .map(([title, rows]) => section(title, rows))
        .join(""),
  );
}
