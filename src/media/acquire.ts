import { join } from "node:path";
import type { MeteredReader } from "./budget.ts";
import { Problem, type Site } from "../config.ts";
import type { CourseSnapshot, openClient } from "../ntulearn/client.ts";
import { SessionRequired } from "../ntulearn/session.ts";
import { type Entry, readSnapshot } from "../evidence.ts";
import { inside, inspectFile } from "../sync/files.ts";
import { courseMedia, mediaIn, type Embed, retainedCandidates } from "./embeds.ts";
import {
  allPairs,
  inventoryVideos,
  mediaDirectory,
  prepareRecordings,
  readReport,
  saveReport,
  type Report,
  type Video,
} from "./library.ts";
import { type Capture, visitCards } from "./provider.ts";
import { offeringIndex } from "./index.ts";
import { probe } from "./speech.ts";

type Sources = Pick<Awaited<ReturnType<typeof openClient>>, "gallery" | "embeds">;
type Player = Capture | string;
export type MediaResult = {
  status: Report["status"];
  gallery: string;
  listed: number;
  embeds: number;
  shares: number;
  external: number;
  online: number;
  transcripts: number;
  matched: number;
  downloads: number;
  attempts: number;
  attachmentBytes: number;
  videoBytes: number;
  duplicates: number;
  ready: number;
  unresolved: number;
  excluded: number;
  evidence: string;
};
const summary = (site: Site): MediaResult => ({
  status: "failed",
  gallery: "unchecked",
  listed: 0,
  embeds: 0,
  shares: 0,
  external: 0,
  online: 0,
  transcripts: 0,
  matched: 0,
  downloads: 0,
  attempts: 0,
  attachmentBytes: 0,
  videoBytes: 0,
  duplicates: 0,
  ready: 0,
  unresolved: 0,
  excluded: 0,
  evidence: join(site.destination, "recordings.json"),
});

export async function retained(
  site: Site,
  entry: Embed,
  player: Capture,
  local: Video[],
  multiple = false,
) {
  if (!player.played || !player.duration) return;
  const expected = new Set(retainedCandidates(entry.page));
  const candidates = local.filter((v) => !v.retired && expected.has(v.path));
  const matches = [];
  for (const file of candidates) {
    try {
      const path = await inside(site.destination, file.path);
      if (multiple) {
        const info = await inspectFile(path);
        if (!info || site.recordings?.[info.sha256]?.entryId !== entry.id) continue;
      }
      await probe(path, player.duration);
      matches.push(file);
    } catch {
      continue;
    }
  }
  return matches.length === 1 ? matches[0] : undefined;
}

export async function supplied(site: Site, player: Capture) {
  if (!player.duration) return;
  const path = join(mediaDirectory, player.id, "Original.mp4");
  const name = await inside(site.destination, path);
  const info = await inspectFile(name);
  if (!info) return;
  if (site.recordings?.[info.sha256]?.entryId !== player.id)
    throw new Problem("Review the supplied recording identity and byte digest.");
  await probe(name, player.duration);
  return {
    id: player.id,
    path,
    title: player.title,
    context: "",
    duration: player.duration,
    captions: player.assets.find((a) => ["vtt", "srt", "txt"].includes(a.type))?.path,
    timings: player.assets.find((a) => a.type === "json")?.path,
  };
}

async function reconcile(
  site: Site,
  local: Video[],
  embeds: Embed[],
  players: Map<string, Player>,
  report: Report,
  metrics: MediaResult,
) {
  const selected = new Map<string, Video>();
  const matched = new Set<string>();
  const links = new Map<string, string>();
  const pages = new Map(embeds.map((e) => [e.id, e]));
  for (const [id, result] of players) {
    const issue = (message: string) => report.errors.push(id + " · " + message);
    if (typeof result === "string") {
      issue(result);
      continue;
    }
    if (result.played) metrics.online++;
    if (result.textPath) metrics.transcripts++;
    for (const asset of result.assets) {
      if (asset.path === result.video?.path) {
        metrics.downloads++;
        metrics.videoBytes += asset.bytes;
      } else metrics.attachmentBytes += asset.bytes;
    }
    const entry = pages.get(id);
    const multiple = entry && embeds.some((e) => e.id !== id && e.page === entry.page);
    const localMatch =
      entry && !entry.provider && (await retained(site, entry, result, local, multiple));
    if (localMatch && !matched.has(localMatch.path) && !result.video) {
      matched.add(localMatch.path);
      links.set(id, join(site.destination, localMatch.path));
      metrics.matched++;
      selected.set(localMatch.path, {
        ...localMatch,
        duration: result.duration,
        captions: result.assets.find((a) => ["vtt", "srt", "txt"].includes(a.type))?.path,
        timings: result.assets.find((a) => a.type === "json")?.path,
      });
      continue;
    }
    let file = result.video;
    try {
      file ??= await supplied(site, result);
    } catch {
      issue("Check the supplied original against the expected duration and player identity.");
      continue;
    }
    if (file) {
      if (!result.played) issue("Online playback unconfirmed. Check the latest edition.");
      if (!result.video) metrics.matched++;
      const digest = (await inspectFile(await inside(site.destination, file.path)))?.sha256;
      const review = digest && site.recordings?.[digest];
      if (review && review.entryId === id && review.nonTeaching) {
        metrics.excluded++;
        result.excluded = { path: file.path, reason: review.notes };
        continue;
      }
      selected.set(file.path, file);
    } else {
      for (const message of result.issues) issue(message);
      if (!result.issues.some((s) => /downloadable video/i.test(s)))
        issue(
          result.played
            ? "No permitted local video was found."
            : "Check online access before matching a local video.",
        );
    }
  }
  for (const file of local) if (!selected.has(file.path)) selected.set(file.path, file);
  return { sources: selected.values(), links };
}

async function manualMedia(site: Site, attempt: string) {
  const receipt = await readSnapshot(site, new Date().toISOString(), false);
  if (!("manifestSha256" in receipt) || !receipt.manifestSha256 || receipt.attemptId !== attempt)
    throw new Problem("Refresh source evidence before inspecting recordings.");
  return courseMedia(site, receipt.manifestSha256);
}

export async function acquire(
  library: string,
  site: Site,
  client: Sources,
  snapshot: CourseSnapshot,
  attempt: string | { entries: Entry[]; issues: string[] },
  signal?: AbortSignal,
  reader?: MeteredReader,
) {
  if (snapshot.course.id !== site.courseId)
    throw new Problem("Check the recording source identity.");
  const media =
    typeof attempt === "string"
      ? await manualMedia(site, attempt)
      : await mediaIn(site, attempt.entries);
  if (typeof attempt !== "string") media.issues.push(...attempt.issues);
  const metrics = summary(site);
  const local = await inventoryVideos(site, media.files);
  const { entries, references, issues } = media;
  const report: Report = {
    siteId: site.siteId,
    status: "complete",
    recordings: [],
    errors: issues,
  };
  metrics.shares = entries.filter((e) => e.provider).length;
  metrics.embeds = entries.length - metrics.shares;
  metrics.external = references;
  const players = new Map<string, Player>();
  const accept = (id: string, result: Player) => {
    signal?.throwIfAborted();
    if (!players.has(id) || typeof result !== "string") players.set(id, result);
  };
  const started = performance.now();
  const gallery = await client.gallery(snapshot, (frame, cards) =>
    visitCards(frame, cards, site, accept),
  );
  const walked = performance.now();
  metrics.gallery = gallery.status;
  metrics.listed = gallery.cards.length;
  report.errors.push(...gallery.issues);
  for (const card of gallery.cards)
    if (!players.has(card.id)) accept(card.id, "Gallery entry not inspected.");
  const remaining = entries.filter(
    (e) => !players.has(e.id) || typeof players.get(e.id) === "string",
  );
  await client.embeds(snapshot, site, remaining, accept);
  for (const e of entries) if (!players.has(e.id)) accept(e.id, "Embedded player not inspected.");
  signal?.throwIfAborted();
  const inspected = performance.now();
  const { sources, links } = await reconcile(site, local, entries, players, report, metrics);
  const { standalone, ...result } = await prepareRecordings(
    library,
    site,
    sources,
    report,
    () => signal?.throwIfAborted(),
    reader,
    typeof attempt !== "string",
  );
  const summaryResult = {
    ...metrics,
    ...result,
    elapsedMs: {
      gallery: Math.round(walked - started),
      embeds: Math.round(inspected - walked),
      local: Math.round(performance.now() - inspected),
    },
    status: report.status,
    unresolved: report.errors.length,
  };
  const shownPaths = new Set(allPairs(report).map((item) => item.videoPath));
  const shownPlayers = new Set<string>();
  for (const file of standalone) {
    shownPaths.add(join(site.destination, file.path));
    if (file.id) shownPlayers.add(file.id);
  }
  for (const [id, path] of links) if (shownPaths.has(path)) shownPlayers.add(id);
  await offeringIndex(site, report, summaryResult, players, shownPlayers, standalone);
  return summaryResult;
}

export async function unavailable(site: Site, issue: unknown, refused = false) {
  const status = refused ? "refused" : "failed";
  const message = refused
    ? "Access refused by the course."
    : issue instanceof Problem
      ? issue.message
      : issue instanceof SessionRequired
        ? "Sign in again to continue."
        : "Could not finish the media scan.";
  const previous = await readReport(site);
  const report: Report = {
    siteId: site.siteId,
    status,
    recordings: previous?.recordings ?? [],
    libraryOnly: previous?.libraryOnly,
    errors: [message],
  };
  await saveReport(site, report);
  const result = {
    ...summary(site),
    status: report.status,
    ready: allPairs(report).length,
    unresolved: 1,
  };
  if (result.ready) await offeringIndex(site, report, result, new Map(), new Set());
  return result;
}
