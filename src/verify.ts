import { readdir, lstat } from "node:fs/promises";
import { join } from "node:path";
import { readReport } from "./media/library.ts";
import { verifyPublished, verifyReviews } from "./media/index.ts";
import { type Config, missing, Problem, ready, select, type Site } from "./config.ts";
import {
  checkCourseBinding,
  checkBytes,
  digest,
  pathKey,
  readSnapshot,
  STATUS,
} from "./evidence.ts";
import { inside, readBounded, sha256 } from "./sync/files.ts";
import { HISTORY, history, priorManifest } from "./sync/history.ts";
import { reason } from "./sync/import.ts";

async function archive(site: Site) {
  await checkCourseBinding(site);
  const root = site.destination;
  const directory = await inside(root, HISTORY);
  const seen = new Map<string, { path: string; proof: string; id: string }>();
  const ambiguous = new Set<string>();
  for (const id of await readdir(directory)) {
    if (id === "Icon\r" || id === ".DS_Store") continue;
    for (const entry of await history(root, digest.parse(id))) {
      const key = pathKey(entry.relativePath);
      const proof = entry.sha256 + "/" + entry.bytes;
      const prior = seen.get(key);
      if (prior) {
        if (entry.relativePath !== prior.path || proof !== prior.proof)
          throw new Problem("Conflicting source history. Check the recorded paths and hashes.");
        if (prior.id !== id) ambiguous.add(key);
        continue;
      }
      await checkBytes(root, entry);
      seen.set(key, { path: entry.relativePath, proof, id });
    }
  }
  if (!seen.size) throw new Problem("No recorded source editions to audit.");
  return { verified: seen.size, ambiguous: ambiguous.size };
}

type Attempt = {
  attemptId: string;
  results: { key: string; status: string; mediaDigest?: string }[];
};

export async function verify(config: Config, key?: string, expected?: Attempt) {
  const sites = [];
  for (const site of select(config, key)) {
    try {
      if (!(await ready(config, site)))
        throw new Problem("Destination unavailable. Check the mount.");
      const r = await readSnapshot(site, new Date().toISOString(), true);
      const saved = expected?.results.find((row) => row.key === site.key);
      if (
        expected &&
        (!saved ||
          !("attemptId" in r) ||
          r.attemptId !== expected.attemptId ||
          r.status !== saved.status)
      )
        throw new Problem("The site receipt no longer matches this manual pull.");
      if (r.status === "legacy") {
        const audit = await archive(site);
        const after = await readBounded(join(site.destination, STATUS), 16384);
        if (!after || !r.bytes.equals(after)) throw new Problem("Import changed. Read it again.");
        sites.push({ key: site.key, status: "legacy", ...audit, coverage: "unknown" });
      } else {
        if (config.libraryRoot && "attemptId" in r) await priorManifest(site, r);
        const verified =
          "counts" in r && r.manifestSha256
            ? r.counts.downloaded + r.counts.skipped + r.counts.markdown
            : 0;
        const audit =
          config.libraryRoot && (await lstat(join(site.destination, HISTORY)).catch(missing))
            ? await archive(site)
            : null;
        const report = config.libraryRoot ? await readReport(site) : null;
        if (expected && (!report || saved?.mediaDigest !== sha256(JSON.stringify(report))))
          throw new Problem("The recording report no longer matches this manual pull.");
        const media = report
          ? {
              status: report.status,
              pairs: await verifyPublished(site, report, config.libraryRoot),
              issues: report.errors.length,
              libraryOnly: report.libraryOnly?.length ?? 0,
              lessons: report.recordings.filter((r) => r.markdownPath).length,
            }
          : config.libraryRoot
            ? { status: "unchecked" }
            : null;
        if (report && !expected) await verifyReviews(config, site, report);
        if (report && JSON.stringify(report) !== JSON.stringify(await readReport(site)))
          throw new Problem("Recording report changed. Check again.");
        sites.push({
          key: site.key,
          status: r.status,
          verified,
          ...(audit && { history: audit }),
          ...(media && { media }),
        });
      }
    } catch (error) {
      sites.push({ key: site.key, status: "invalid", issue: reason(error) });
    }
  }
  return {
    ok:
      sites.length > 0 &&
      sites.every(
        (s) =>
          s.status === "complete" && (!("media" in s) || !s.media || s.media.status === "complete"),
      ),
    sites,
    upstream: "unchecked",
  };
}
