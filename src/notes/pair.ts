import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type Config, Problem, ready, type Site } from "../config.ts";
import { digest } from "../evidence.ts";
import { type MeteredReader } from "../media/budget.ts";
import { type Recording, relativeMediaPath, verifyPairs } from "../media/library.ts";
import { checkBody } from "../media/lesson.ts";
import { inside, publish, readBounded, sha256 } from "../sync/files.ts";
import { pages, passages } from "./alignment.ts";
import { compare, type Comparison } from "./compare.ts";
import { check } from "./report.ts";
import { fingerprint, readPdf, registeredFile, type Source } from "./sources.ts";

const record = z.strictObject({
  stamp: digest,
  seal: digest,
  result: z.strictObject({
    outcome: z.enum(["suggested", "no-change", "unmatched"]),
    body: z.string(),
    pages: z.array(z.int().min(1).max(256)).max(5),
  }),
});
async function mediaStamp(site: Site, r: Recording) {
  const folder = await inside(site.destination, "Recordings/" + r.videoSha256);
  const seal = await inside(folder, "Lesson.json");
  const bytes = await readBounded(seal, 512 * 1024);
  const timed = bytes && digest.safeParse(JSON.parse(bytes.toString("utf8")).timedTextSha256).data;
  if (!timed) throw new Problem("No timed transcript. Check playback.");
  if (r.assets!.length > 300) throw new Problem("Check the local recording assets.");
  const files = [
    r.videoPath,
    r.textPath,
    r.markdownPath!,
    seal,
    join(folder, timed + ".txt"),
    ...r.assets!.map((a) => a.path),
  ];
  const stamps = await Promise.all(
    files.map(async (file) => {
      const name = relativeMediaPath(site, file);
      if ((await inside(site.destination, name)) !== file)
        throw new Problem("Check the local recording path.");
      return fingerprint(file);
    }),
  );
  return { timed, stamp: sha256(JSON.stringify([r, stamps])) };
}

export async function reviewPair(
  config: Config,
  directory: string,
  reader: MeteredReader | undefined,
  site: Site,
  r: Recording,
  source: Source,
  verifyFeed: () => Promise<void>,
) {
  const pdf = await registeredFile(config, source);
  const media = await mediaStamp(site, r);
  const batch = sha256(
    JSON.stringify([
      "lecture-checks",
      site.siteId,
      r.videoSha256,
      r.textSha256,
      r.markdownSha256,
      media.timed,
      source.sha256,
    ]),
  );
  const stamp = sha256(media.stamp + pdf.stamp);
  const cache = await inside(directory, batch + ".json");
  const prior = await readBounded(cache, 128 * 1024);
  const cached = prior ? record.parse(JSON.parse(prior.toString("utf8"))) : null;
  const seal = (stamp: string, result: Comparison) =>
    sha256(batch + stamp + JSON.stringify(result));
  if (cached && cached.seal !== seal(cached.stamp, cached.result))
    throw new Problem("Check the saved lecture comparison before retrying.");
  async function current() {
    await verifyFeed();
    if (
      !(await ready(config, site)) ||
      (await registeredFile(config, source)).stamp !== pdf.stamp ||
      (await mediaStamp(site, r)).stamp !== media.stamp
    )
      throw new Problem("Source or recording changed during review. Retry with verified files.");
  }
  let result = cached?.result;
  if (!cached || cached.stamp !== stamp) {
    const data = await readPdf(pdf.path, source.sha256);
    await verifyPairs(site, {
      siteId: site.siteId,
      status: "complete",
      recordings: [r],
      errors: [],
    });
    await current();
    if (!cached) {
      const folder = await mkdtemp(join(directory, "compare-"));
      try {
        await writeFile(join(folder, "source.pdf"), data, { mode: 0o600 });
        const transcript = await passages(site.destination, r);
        const texts = await pages(directory, folder, source.sha256);
        await compare({
          directory: folder,
          reader,
          batch,
          recording: r,
          screen: site.recordings?.[r.videoSha256]?.screen,
          pdfHash: source.sha256,
          texts,
          transcript,
          current,
          async accept(value) {
            await publish(
              cache,
              JSON.stringify({ stamp, seal: seal(stamp, value), result: value }) + "\n",
            );
            result = value;
          },
        });
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    }
  }
  if (!result) throw new Problem("No comparison result. Inspect the previous attempt.");
  if (result.outcome !== "suggested") {
    if (!cached) await current();
    return { outcome: result.outcome };
  }
  const label = {
    lecture: "Lecture notes",
    annotation: "Annotated lecture notes",
    revision: "Revised lecture notes",
  }[source.role];
  const title = source.week ? "Week " + source.week + " · " + label : label;
  const body = "# " + title + "\n\n" + result.body;
  checkBody(body, []);
  const reviewSha256 = sha256(body);
  const lessonPath = "Recordings/" + r.videoSha256 + "/Lesson.md";
  const notes = "Recordings/" + r.videoSha256 + "/Notes";
  const reviewPath = notes + "/" + reviewSha256 + ".md";
  const link = check.parse({
    siteId: site.siteId,
    target: site.module,
    videoSha256: r.videoSha256,
    lessonPath,
    lessonSha256: r.markdownSha256,
    textSha256: r.textSha256,
    sourceEdition: source.edition,
    sourceSha256: source.sha256,
    reviewPath,
    reviewSha256,
    pages: result.pages,
  });
  await current();
  await mkdir(await inside(site.destination, notes), { recursive: true, mode: 0o700 });
  await publish(await inside(site.destination, reviewPath), body);
  return { outcome: result.outcome, link, current };
}
