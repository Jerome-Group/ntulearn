import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { type Config, Problem, ready, type Site } from "../config.ts";
import { meteredReader, type MeteredReader } from "../media/budget.ts";
import { libraryIndex } from "../media/index.ts";
import { readReport } from "../media/library.ts";
import { locked } from "../run.ts";
import { inside, inspectFile, readBounded, sha256 } from "../sync/files.ts";
import { reason } from "../sync/import.ts";
import { reviewPair } from "./pair.ts";
import { type Check, index, save, type Summary, summary } from "./report.ts";
import { feedBytes, registrations, selected, type Source } from "./sources.ts";

class StaleFeed extends Problem {}

type Found = { link: Check; current: () => Promise<void> };

async function reviewSite(
  config: Config,
  directory: string,
  reader: MeteredReader | undefined,
  site: Site,
  sources: Source[],
  status: Summary,
  found: Found[],
  stable: () => Promise<void>,
) {
  if (!(await ready(config, site))) throw new Problem("Check the local site binding.");
  const path = await inside(site.destination, "recordings.json");
  const hash = (await inspectFile(path))?.sha256;
  const report = await readReport(site);
  const recordings =
    report?.recordings.filter(
      (r) =>
        /^Lecture(?: Part \d+)?$/i.test(r.purpose ?? "") &&
        r.markdownSha256 &&
        r.markdownPath &&
        r.assets &&
        !site.recordings?.[r.videoSha256]?.nonTeaching,
    ) ?? [];
  if (!recordings.length) {
    status.waiting += sources.length;
    return;
  }
  async function current() {
    await stable();
    if (!hash || (await inspectFile(path))?.sha256 !== hash)
      throw new Problem("Recording report changed. Retry with the latest report.");
  }
  const pairs = Array.from(new Map(recordings.map((r) => [r.videoSha256, r])).values());
  for (const row of sources) {
    pairs.sort((a, b) => Number(b.week === row.week) - Number(a.week === row.week));
    for (const r of pairs) {
      try {
        const pair = await reviewPair(config, directory, reader, site, r, row, current);
        if (pair.link) found.push({ link: pair.link, current: pair.current });
        else if (pair.outcome === "unmatched") status.unmatched++;
        else status.noChange++;
      } catch (error) {
        if (error instanceof StaleFeed) throw error;
        status.issues.push(
          [site.key, row.edition.slice(0, 12), r.videoSha256.slice(0, 12), reason(error)].join(
            " · ",
          ),
        );
      }
    }
  }
}

async function run(config: Config, status: Summary) {
  const directory = await inside(config.directory, "note-checks");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    const raw = await feedBytes(config);
    if (raw) {
      const { rows, invalid } = registrations(config, raw);
      const sourcesSha256 = sha256(raw);
      status.sourcesSha256 = sourcesSha256;
      status.registered = rows.length;
      if (invalid)
        status.issues.push(
          "Check " + invalid + " invalid, duplicate or unbound lecture registrations.",
        );
      async function stable() {
        const fresh = await feedBytes(config);
        const file = await readBounded(config.configPath, 1024 * 1024);
        if (
          !fresh ||
          sha256(fresh) !== sourcesSha256 ||
          !file ||
          sha256(file) !== config.configDigest
        )
          throw new StaleFeed("Registrations or settings changed. Retry the updated selection.");
      }
      const found: Found[] = [];
      const reader = meteredReader(config, "notes", randomUUID());
      for (const site of config.courses) {
        const sources = rows.filter((row) => row.siteId === site.siteId);
        if (!sources.length) continue;
        try {
          await reviewSite(config, directory, reader, site, sources, status, found, stable);
        } catch (error) {
          if (error instanceof StaleFeed) throw error;
          status.issues.push(site.key + " · " + reason(error));
        }
      }
      const checks: Check[] = [];
      for (const { link, current } of found) {
        try {
          await current();
          const site = config.courses.find((s) => s.siteId === link.siteId)!;
          if (
            (await inspectFile(await inside(site.destination, link.reviewPath)))?.sha256 !==
            link.reviewSha256
          )
            throw new Problem("The lecture comparison changed. Preserve the edit.");
          checks.push(link);
        } catch (error) {
          if (error instanceof StaleFeed) throw error;
          status.issues.push(link.sourceEdition.slice(0, 12) + " · " + reason(error));
        }
      }
      await stable();
      const output = index.parse({
        schemaVersion: 1,
        producer: "ntulearn",
        kind: "lecture-checks",
        sourcesSha256,
        checks,
      });
      const last = await readBounded(await inside(directory, "latest.json"), 8 * 1024 * 1024);
      await save(directory, "latest.json", output);
      status.suggested = checks.length;
      if (checks.length || (last && index.parse(JSON.parse(last.toString("utf8"))).checks.length))
        await libraryIndex(config);
      if (!status.waiting) status.status = "complete";
    }
  } catch (error) {
    status.issues.push(
      error instanceof Problem
        ? error.message
        : "Check the registered sources, local evidence and library index.",
    );
  }
  if (status.issues.length) {
    status.ok = false;
    status.status = "attention";
  }
  await save(directory, "status.json", summary.parse(status));
  return status;
}

export async function reviewNotes(config: Config) {
  const status: Summary = {
    ok: true,
    status: "waiting",
    sourcesSha256: null,
    registered: 0,
    waiting: 0,
    unmatched: 0,
    noChange: 0,
    suggested: 0,
    issues: [],
  };
  if (!config.libraryRoot || !config.courses.some((s) => selected(config, s)))
    return { ...status, status: "disconnected" };
  await mkdir(config.directory, { recursive: true, mode: 0o700 });
  return locked(config.directory, () => locked(config.libraryRoot!, () => run(config, status)));
}
