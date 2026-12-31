import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import { MANIFEST, manifestSchema } from "../src/evidence.ts";
import { courseMedia } from "../src/media/embeds.ts";
import { offeringIndex } from "../src/media/index.ts";
import { saveText } from "../src/media/library.ts";
import { filingEvidence } from "../src/pull.ts";
import { sha256 } from "../src/sync/files.ts";
import { checkChart } from "./support/flow.ts";
import { captions, mediaFixture, visualFixture } from "./support/board.ts";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "manual library "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const libraryRoot = join(root, "collection"),
    file = join(root, "courses.json");
  mkdirSync(libraryRoot);
  mkdirSync(join(root, "profile"), { mode: 0o700 });
  const entries = ["one", "two"].map((courseId, i) => ({
    courseId,
    key: i ? "AB1234-TUT" : "AB1234",
    module: "Y1S1/AB1234",
    enabled: false,
    destination: join(libraryRoot, courseId),
  }));
  for (const site of entries) {
    mkdirSync(site.destination);
    writeFileSync(join(site.destination, ".ntulearn-site"), sha256(site.courseId) + "\n");
  }
  const save = (extra: object = {}) =>
    writeFileSync(
      file,
      JSON.stringify({
        libraryRoot,
        driveMountPath: root,
        profilePath: join(root, "profile"),
        statePath: join(root, "runtime", "state.json"),
        courses: entries,
        ...extra,
      }),
    );
  save();
  let clock = "2026-06-10T21:01:00.000Z";
  function run(step: string, code: number, ...args: string[]) {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        new URL("support/campus.ts", import.meta.url).href,
        fileURLToPath(new URL("../src/cli.mjs", import.meta.url)),
        ...args,
      ],
      {
        timeout: 30000,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: join(root, "tools") + ":" + process.env.PATH,
          NTULEARN_CONFIG_PATH: file,
          NTULEARN_SCENARIO: step,
          NTULEARN_CLOCK: clock,
        },
      },
    );
    assert.equal(result.status, code, result.stdout + result.stderr);
    return result.stdout ? JSON.parse(result.stdout) : null;
  }
  return { save, root, file, libraryRoot, run, entries, at: (now: string) => (clock = now) };
}

test("manual pull resumes after interruption and refusal without scheduling a site", async (t) => {
  const { root, entries, run, file, save } = fixture(t);
  const trace: [string, string, string][] = [];
  const move = (from: string, action: string, to: string) => trace.push([from, action, to]);
  const first = run("first", 0, "pull", "all");
  assert.equal(first.memberships, 2);
  assert.ok(first.elapsedMs.acquisition > 0);
  assert.ok(first.results[0].media.elapsedMs.gallery >= 0);
  assert.equal(first.results[0].media.gallery, "absent");
  assert(
    first.results.every((row: { counts: { downloaded: number } }) => row.counts.downloaded === 1),
  );
  move("disconnected", "pull", first.status);
  assert.equal(run("interrupted", 42, "pull", "AB1234"), null);
  const status = run("repeat", 0, "status");
  assert.equal(status.status, "disconnected");
  assert.equal(status.manual.current, "AB1234");
  run("interrupted", 1, "retry-filing");
  move(first.status, "interrupted", status.manual.status);
  const retry = run("refused", 1, "pull", "all");
  assert.equal(retry.results[1].media.status, "refused");
  assert.equal(retry.results[0].counts.downloaded, 1);
  move(status.manual.status, "resume", retry.status);
  const recovered = run("repeat", 0, "pull", "all");
  move(retry.status, "retry", recovered.status);
  assert.equal(recovered.results[0].counts.downloaded, 0);
  assert.equal(recovered.results[0].counts.skipped, 1);
  assert.equal(recovered.results[1].counts.skipped, 1);
  assert.equal(run("repeat", 0, "watchdog").status, "disconnected");
  assert.equal(existsSync(join(root, "runtime/latest.json")), false);
  assert((await loadConfig(root, file)).courses.every((s) => !s.enabled));
  const folder = entries[0]!.destination;
  const history = run("repeat", 0, "verify", "AB1234");
  assert(history.sites[0].history.verified >= 3);
  writeFileSync(join(folder, "01 Week 1", "01 Slides.pdf"), "damaged");
  const damaged = run("repeat", 1, "verify", "AB1234");
  assert.equal(damaged.sites[0].status, "invalid");
  move(recovered.status, "earlier edition changed", damaged.sites[0].status);
  checkChart("manual-library", "pull", trace);
  save({ courses: [{ ...entries[1], enabled: true }, entries[0]] });
  const scheduled = run("repeat", 0, "watchdog");
  assert.equal(scheduled.results.length, 1);
  assert.equal(scheduled.results[0].key, "AB1234-TUT");
  assert.equal(scheduled.results[0].media, undefined);
  assert.equal(run("repeat", 0, "status").due, "complete");
});

test("a manual handoff rejects apparent success with a mismatched site or a preview", async (t) => {
  const { root, file, run, save } = fixture(t);
  const config = await loadConfig(root, file);
  const selected = config.courses[0]!;
  const observed = {
    key: selected.key,
    siteId: selected.siteId,
    status: "verified",
    finishedAt: "2026-06-10T21:01:00.000Z",
  };
  const receipt = {
    mode: "manual",
    preview: false,
    gaps: [],
    imports: { sites: [observed] },
  };
  assert.equal(filingEvidence(receipt, 0, [observed]), "complete");
  assert.throws(() => filingEvidence(receipt, 2, [observed]));
  assert.throws(() => filingEvidence({ ...receipt, gaps: ["missing report"] }, 0, [observed]));
  assert.throws(() => filingEvidence({ ...receipt, preview: true }, 0, [observed]));
  assert.throws(() =>
    filingEvidence(receipt, 0, [
      observed,
      { ...observed, key: "AB1234-TUT", siteId: sha256("two") },
    ]),
  );
  assert.throws(() =>
    filingEvidence(
      { ...receipt, imports: { sites: [{ ...observed, siteId: sha256("two") }] } },
      0,
      [observed],
    ),
  );
  const launcher = join(root, "file"),
    output = join(root, "args");
  writeFileSync(
    launcher,
    "#!/bin/sh\nprintf '%s\\n' \"$@\" > '" +
      output +
      "'\nprintf '%s\\n' '" +
      JSON.stringify(receipt) +
      "'\n",
    { mode: 0o700 },
  );
  save({ academicOS: { launcher, config: file } });
  const script = readFileSync(launcher);
  writeFileSync(launcher, "#!/bin/sh\nexit 1\n");
  const failed = run("first", 1, "pull", "AB1234");
  assert.equal(failed.acquisition, "complete");
  assert.equal(failed.filing.status, "failed");
  writeFileSync(launcher, script);
  const recovered = run("interrupted", 0, "retry-filing");
  assert.equal(recovered.attemptId, failed.attemptId);
  assert.equal(recovered.filing.status, "complete");
  const saved = run("repeat", 0, "status").manual;
  assert.equal(saved.status, "complete");
  assert.deepEqual(saved.results, failed.results);
  checkChart("manual-library", "filing", [
    [failed.acquisition, "consumer unavailable", failed.filing.status],
    [failed.filing.status, "retry saved attempt", recovered.filing.status],
  ]);
  assert.deepEqual(readFileSync(output, "utf8").trim().split("\n"), [
    "imports",
    "file",
    "--config",
    file,
    "--site",
    "AB1234",
    "--json",
  ]);
  const source = join(root, "collection", "one", "01 Week 1", "01 Slides.pdf");
  const intact = readFileSync(source);
  writeFileSync(source, "changed");
  run("interrupted", 1, "retry-filing");
  writeFileSync(source, intact);
  const stale = {
    ...receipt,
    imports: {
      sites: [
        {
          key: selected.key,
          siteId: selected.siteId,
          status: "verified",
          finishedAt: "2022-01-01T00:00:00.000Z",
        },
      ],
    },
  };
  writeFileSync(launcher, "#!/bin/sh\nprintf '%s\\n' '" + JSON.stringify(stale) + "'\n");
  assert.equal(run("first", 1, "pull", "AB1234").filing.status, "failed");
  writeFileSync(launcher, "#!/bin/sh\nprintf 'invalid'\n");
  assert.equal(run("first", 1, "pull", "AB1234").filing.status, "failed");
});

test("a local recording needs verified text and keeps earlier corrections", (t) => {
  const { entries, root, run, libraryRoot } = fixture(t);
  const course = entries[0]!.destination;
  const tools = join(root, "tools");
  mkdirSync(tools);
  const tracks = {
    format: { duration: "8" },
    streams: [{ codec_type: "audio" }, { codec_type: "video", width: 1024, height: 768 }],
  };
  writeFileSync(
    join(tools, "ffprobe"),
    "#!/bin/sh\nprintf '%s\\n' '" + JSON.stringify(tracks) + "'\n",
    { mode: 0o700 },
  );
  writeFileSync(join(tools, "ffmpeg"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const name = join(course, "Week 1 Tutorial 2026-08-11");
  const report = () => JSON.parse(readFileSync(join(course, "recordings.json"), "utf8"));
  const trace: [string, string, string][] = [];
  writeFileSync(name + ".mp4", "synthetic video");
  const missing = run("first", 1, "pull", "AB1234");
  assert.equal(missing.results[0].media.ready, 0);
  const prior = report().status;
  trace.push(["absent", "no transcript", prior]);
  writeFileSync(name + ".vtt", "WEBVTT\n\n00:00.000 --> 00:08.000\nFirst take x equal to 3.\n");
  const first = run("first", 0, "pull", "AB1234");
  const received = report();
  assert.equal(first.results[0].media.ready, 1);
  assert.equal(received.recordings[0].week, 1);
  assert.equal(received.recordings[0].purpose, "Tutorial");
  assert.equal(received.recordings[0].date, "2026-08-11");
  const index = readFileSync(join(course, "Recordings.html"), "utf8");
  assert(index.includes("Week%201%20Tutorial%202026-08-11.mp4"));
  const transcript = linkedText(course);
  assert(transcript.endsWith(".txt"));
  const document = readFileSync(transcript, "utf8");
  const uri = document.match(/^Video: (file:.+)$/m)?.[1];
  assert(uri);
  assert.equal(fileURLToPath(uri), name + ".mp4");
  assert.match(document, /First take x equal to 3/);
  trace.push([prior, "caption added", received.status]);
  const corrected = "First take x equal to 3. Sorry, x equals 4.\n";
  writeFileSync(join(course, "Recordings", sha256("synthetic video"), "Reviewed.txt"), corrected);
  run("first", 0, "pull", "AB1234");
  const fresh = report(),
    pair = fresh.recordings[0];
  assert.equal(received.recordings[0].id, pair.id);
  assert.notEqual(received.recordings[0].textPath, pair.textPath);
  assert.equal(pair.textSha256, sha256(corrected));
  assert.match(readFileSync(received.recordings[0].textPath, "utf8"), /equal to 3/);
  trace.push([received.status, "correction retained", fresh.status]);
  writeFileSync(pair.textPath, corrected.replace("4", "5"));
  const changed = run("first", 1, "verify", "AB1234").sites[0];
  assert.equal(changed.status, "invalid");
  trace.push([fresh.status, "text changed", changed.status]);
  writeFileSync(pair.textPath, corrected);
  const restored = run("first", 0, "verify", "AB1234").sites[0];
  trace.push([changed.status, "restore exact bytes", restored.status]);
  const file = join(course, "Recordings.html");
  const revised = readFileSync(file, "utf8");
  const path = linkedText(course);
  assert.notEqual(path, transcript);
  const revisedText = readFileSync(path, "utf8");
  assert(revisedText.endsWith(corrected));
  writeFileSync(file, index);
  assert.equal(run("repeat", 1, "verify", "AB1234").sites[0].status, "invalid");
  writeFileSync(file, revised);
  writeFileSync(path, document);
  const broken = run("repeat", 1, "verify", "AB1234").sites[0];
  assert.equal(broken.status, "invalid");
  assert.equal(readFileSync(path, "utf8"), document);
  trace.push([restored.status, "linked text changed", broken.status]);
  writeFileSync(path, revisedText);
  assert.equal(run("interrupt-second", 42, "pull", "all"), null);
  renameSync(path, path + ".kept");
  assert.equal(run("repeat", 1, "verify", "AB1234").sites[0].status, "invalid");
  const resumed = run("repeat", 0, "pull", "all");
  assert.notEqual(resumed.results[0].resumed, true);
  assert.equal(readFileSync(path, "utf8"), revisedText);
  const rebuilt = run("repeat", 0, "verify", "AB1234").sites[0];
  trace.push([broken.status, "repeat pull", rebuilt.status]);
  checkChart("manual-library", "recording", trace);
  renameSync(join(libraryRoot, "Recordings.html"), join(libraryRoot, "saved.html"));
  assert.equal(run("repeat", 1, "verify", "AB1234").sites[0].status, "invalid");
  run("repeat", 0, "pull", "AB1234");
  assert.equal(run("repeat", 0, "verify", "AB1234").sites[0].media.pairs, 1);
});

test("losing the stored history cannot trigger a bulk refetch or a successful filing", (t) => {
  const { root, entries, run, save, file } = fixture(t);
  run("first", 0, "pull", "all");
  const folder = entries[0]!.destination;
  const requests = () =>
    readFileSync(join(root, "requests.txt"), "utf8")
      .split("\n")
      .filter((path) => path.startsWith("/"));
  const launcher = join(root, "file");
  writeFileSync(launcher, '#!/bin/sh\ntouch "' + join(root, "invoked") + '"\nexit 1\n', {
    mode: 0o700,
  });
  renameSync(join(folder, "Source editions"), join(folder, "preserved"));
  save({ academicOS: { launcher, config: file } });
  const before = requests();
  const failed = run("revised", 1, "pull", "AB1234");
  assert.equal(failed.results[0].status, "failed");
  assert.match(failed.results[0].issues[0], /inventory missing/);
  assert.deepEqual(requests(), before);
  assert.equal(failed.filing.status, "failed");
  assert(!existsSync(join(root, "invoked")));
});

test("a surviving manifest protects each source even if the receipt is lost", (t) => {
  const { root, entries, run } = fixture(t);
  run("first", 0, "pull", "AB1234");
  const course = entries[0]!.destination;
  const manifest = join(course, "Source manifest.json");
  const original = readFileSync(manifest, "utf8");
  const entry = JSON.parse(original).entries.find(
    (item: { kind: string }) => item.kind === "attachment",
  );
  const directory = join(course, "Source editions", entry.sourceIdentity);
  const requests = () =>
    readFileSync(join(root, "requests.txt"), "utf8")
      .split("\n")
      .filter((row) => row.startsWith("/"));
  const before = requests();
  renameSync(directory, join(course, "saved"));
  assert.equal(run("first", 1, "verify", "AB1234").sites[0].status, "invalid");
  for (const missing of ["one", "all"]) {
    if (missing === "all") {
      renameSync(join(course, "Sync status.json"), join(course, "first-status"));
      renameSync(join(course, "Source editions"), join(course, "history"));
    }
    const result = run("first", 1, "pull", "AB1234");
    assert.match(result.results[0].issues[0], /inventory missing/);
    assert.deepEqual(requests(), before);
    assert.equal(readFileSync(manifest, "utf8"), original);
  }
  renameSync(join(course, "history"), join(course, "Source editions"));
  renameSync(join(course, "saved"), directory);
  assert.equal(run("first", 0, "pull", "AB1234").results[0].transfers.bytes, 0);
});

test("interrupted first publication recovers the exact PDF without a second transfer", (t) => {
  const { entries, root, run } = fixture(t);
  const course = entries[0]!.destination;
  run("stop-published", 42, "pull", "AB1234");
  const files = () =>
    readdirSync(course, { recursive: true, encoding: "utf8" }).filter((name) =>
      name.endsWith(".pdf"),
    );
  const first = files();
  assert.equal(first.length, 1);
  assert(!existsSync(join(course, "Source manifest.json")));
  const path = join(course, first[0]!);
  const original = readFileSync(path);
  writeFileSync(path, "Personal annotations");
  assert.equal(run("repeat", 1, "pull", "AB1234").results[0].status, "partial");
  assert.equal(readFileSync(path, "utf8"), "Personal annotations");
  assert.deepEqual(files(), first);
  writeFileSync(path, original);
  const retry = run("repeat", 0, "pull", "AB1234").results[0];
  assert.deepEqual(retry.transfers, { files: 0, bytes: 0 });
  assert.deepEqual(files(), first);
  assert.equal(
    readFileSync(join(root, "requests.txt"), "utf8").match(/\/bbcswebdav\//g)?.length,
    1,
  );
  assert.equal(run("repeat", 0, "verify", "AB1234").sites[0].status, "complete");
});

test("interruption before the first payload leaves a recoverable empty destination", (t) => {
  const { entries, run } = fixture(t);
  run("stop-before", 42, "pull", "AB1234");
  const course = entries[0]!.destination;
  assert(
    !readdirSync(course, { recursive: true, encoding: "utf8" }).some((name) =>
      name.endsWith(".pdf"),
    ),
  );
  assert.equal(run("repeat", 0, "pull", "AB1234").results[0].transfers.files, 1);
  assert.equal(run("repeat", 0, "pull", "AB1234").results[0].transfers.files, 0);
  assert.equal(run("repeat", 0, "verify", "AB1234").sites[0].status, "complete");
});

test("a partial import cannot forget an omitted attachment or a superseded edition", (t) => {
  const { root, entries, run } = fixture(t);
  const course = entries[0]!.destination;
  const manifest = () => JSON.parse(readFileSync(join(course, "Source manifest.json"), "utf8"));
  const requests = () => readFileSync(join(root, "requests.txt"), "utf8");
  run("first", 0, "pull", "AB1234");
  const item = manifest().entries.find((x: { kind: string }) => x.kind === "attachment");
  const file = join(course, item.relativePath);
  const folder = join(course, "Source editions", item.sourceIdentity);
  const originalRecord = join(folder, readdirSync(folder)[0]!);
  const checkMissing = () => {
    const before = requests();
    const saved = join(root, "preserved");
    renameSync(originalRecord, saved);
    assert.equal(run("first", 1, "verify", "AB1234").sites[0].status, "invalid");
    const result = run("repeat", 1, "pull", "AB1234").results[0];
    assert.match(result.issues[0], /inventory missing/);
    assert.equal(result.status, "failed");
    assert.doesNotMatch(requests().slice(before.length), /\/bbcswebdav\//);
    renameSync(saved, originalRecord);
  };
  const bytes = readFileSync(file);
  writeFileSync(file, "Keep this local edit");
  assert.equal(run("first", 1, "pull", "AB1234").results[0].status, "partial");
  assert(!manifest().entries.some((x: { kind: string }) => x.kind === "attachment"));
  writeFileSync(file, bytes);
  const checkpoint = join(course, ".ntulearn-editions");
  renameSync(checkpoint, join(root, "checkpoint"));
  checkMissing();
  renameSync(join(root, "checkpoint"), checkpoint);
  assert.equal(run("first", 0, "pull", "AB1234").results[0].transfers.bytes, 0);
  run("revised", 0, "pull", "AB1234");
  run("repeat", 0, "pull", "AB1234");
  checkMissing();
  assert.equal(run("first", 0, "pull", "AB1234").results[0].transfers.bytes, 0);
  assert.deepEqual(readFileSync(file), bytes);
  writeFileSync(checkpoint, "unrecognized");
  const before = requests();
  assert.match(run("first", 1, "pull", "AB1234").results[0].issues[0], /inventory missing/);
  assert.doesNotMatch(requests().slice(before.length), /\/bbcswebdav\//);
  assert.equal(readFileSync(checkpoint, "utf8"), "unrecognized");
});

test("an incomplete batch files only sites with a current receipt", async (t) => {
  const { root, entries, run, save, file } = fixture(t);
  run("first", 0, "pull", "all");
  const launcher = join(root, "file");
  const selected = (await loadConfig(root, file)).courses[1]!;
  const observed = {
    key: selected.key,
    siteId: selected.siteId,
    status: "verified",
    finishedAt: "2026-06-10T21:01:00.000Z",
  };
  const receipt = {
    mode: "manual",
    preview: false,
    gaps: [],
    imports: { sites: [observed] },
  };
  writeFileSync(
    launcher,
    "#!/bin/sh\nprintf '%s\\n' \"$@\" >> '" +
      join(root, "requests-file") +
      "'\nprintf '%s\\n' '" +
      JSON.stringify(receipt) +
      "'\n",
    { mode: 0o700 },
  );
  const stale = entries[0]!.destination;
  save({
    academicOS: { launcher, config: file },
    courses: [{ ...entries[0], module: undefined }, entries[1]],
  });
  run("repeat", 0, "pull", "all");
  for (const name of ["recordings.json", "Sync status.json"]) {
    renameSync(join(stale, name), join(stale, "hidden"));
    run("interrupted", 1, "retry-filing");
    renameSync(join(stale, "hidden"), join(stale, name));
  }
  writeFileSync(join(root, "requests-file"), "");
  renameSync(join(stale, ".ntulearn-site"), join(stale, "preserved"));
  save({ academicOS: { launcher, config: file } });
  const result = run("repeat", 1, "pull", "all");
  assert.equal(result.filing.status, "gaps");
  assert.deepEqual(result.filing.skipped, ["AB1234"]);
  assert.equal(result.filing.sites.length, 1);
  assert.equal(result.filing.sites[0].status, "complete");
  assert.deepEqual(JSON.parse(readFileSync(result.filing.sites[0].report, "utf8")), receipt);
  assert.deepEqual(readFileSync(join(root, "requests-file"), "utf8").trim().split("\n"), [
    "imports",
    "file",
    "--config",
    file,
    "--site",
    "AB1234-TUT",
    "--json",
  ]);
  const retry = run("interrupted", 1, "retry-filing");
  assert.deepEqual(retry.filing.skipped, ["AB1234"]);
  assert.equal(retry.filing.sites[0].status, "complete");
});

test("the old source-only command cannot bypass manual filing in a private library", (t) => {
  const { run, root } = fixture(t);
  run("first", 1, "sync", "AB1234");
  assert(!existsSync(join(root, "requests.txt")));
});

test("missing recording evidence cannot pass an offline library check", (t) => {
  const { entries, run } = fixture(t);
  run("first", 0, "pull", "AB1234");
  const root = entries[0]!.destination;
  renameSync(join(root, "recordings.json"), join(root, "preserved"));
  const site = run("repeat", 1, "verify", "AB1234").sites[0];
  assert.equal(site.status, "complete");
  assert.equal(site.media.status, "unchecked");
});

test("an interrupted batch continues after the last verified site and checks it again next time", (t) => {
  const { root, entries, run } = fixture(t);
  const calls = () =>
    readFileSync(join(root, "requests.txt"), "utf8")
      .split("\n")
      .filter((line) => line.endsWith("/courses/one")).length;
  assert.equal(run("interrupt-second", 42, "pull", "all"), null);
  const halted = run("repeat", 0, "status").manual;
  assert.equal(halted.current, "AB1234-TUT");
  assert.equal(halted.results.length, 1);
  assert.equal(calls(), 1);
  const resumed = run("repeat", 0, "pull", "all");
  assert.equal(resumed.attemptId, halted.attemptId);
  assert.equal(resumed.results[0].resumed, true);
  assert.equal(calls(), 1);
  const fresh = run("repeat", 0, "pull", "all");
  assert.notEqual(fresh.attemptId, resumed.attemptId);
  assert.equal(calls(), 2);
  assert.equal(fresh.results[0].transfers.files, 0);
  assert.equal(fresh.results[0].transfers.bytes, 0);
  assert.equal(run("interrupt-second", 42, "pull", "all"), null);
  writeFileSync(join(entries[0]!.destination, "01 Week 1", "01 Slides.pdf"), "bad original");
  const changed = run("repeat", 1, "pull", "all");
  assert.notEqual(changed.results[0].resumed, true);
  assert.equal(calls(), 4);
});

test("resuming a batch retries partial media even when all published pairs verify", (t) => {
  const { root, entries, run } = fixture(t);
  const tools = join(root, "tools");
  mkdirSync(tools);
  mediaFixture(tools);
  const name = join(entries[0]!.destination, "Week 1 Tutorial 2026-08-11");
  writeFileSync(name + ".mp4", "synthetic video");
  assert.equal(run("interrupt-second", 42, "pull", "all"), null);
  const halted = run("repeat", 0, "status").manual;
  const row = halted.results[0];
  assert.equal(row.status, "complete");
  assert.equal(row.media.status, "partial");
  assert.equal(row.media.ready, 0);
  writeFileSync(name + ".vtt", captions);
  const retry = run("repeat", 0, "pull", "all");
  assert.equal(retry.attemptId, halted.attemptId);
  const site = retry.results[0];
  assert.notEqual(site.resumed, true);
  assert.equal(site.media.status, "complete");
  assert.equal(site.media.ready, 1);
  assert.equal(site.transfers.bytes, 0);
});

test("resuming a batch retries unread materials even when the gallery is complete", (t) => {
  const { run } = fixture(t);
  assert.equal(run("interrupt-unread", 42, "pull", "all"), null);
  const halted = run("repeat", 0, "status").manual;
  assert.equal(halted.results[0].status, "partial");
  assert.equal(halted.results[0].media.status, "complete");
  const retry = run("repeat", 0, "pull", "all");
  assert.equal(retry.attemptId, halted.attemptId);
  const site = retry.results[0];
  assert.notEqual(site.resumed, true);
  assert.equal(site.status, "complete");
  assert.equal(site.transfers.bytes, 0);
});

test("the daily roster separates locked, empty, refused and failed sites without contacting disabled sites or media", (t) => {
  const { run, root, entries, save, libraryRoot } = fixture(t);
  const others = ["shut", "empty", "denied", "offline"].map((courseId) => {
    const destination = join(libraryRoot, courseId);
    mkdirSync(destination);
    writeFileSync(join(destination, ".ntulearn-site"), sha256(courseId) + "\n");
    return { courseId, key: courseId, enabled: true, destination, module: "Y1S1/AB1234" };
  });
  const first = entries[0]!;
  save({ courses: [...others, { ...first, enabled: true }, entries[1]] });
  const index = join(libraryRoot, "Recordings.html");
  writeFileSync(index, "My index");
  const report = join(first.destination, "recordings.json");
  writeFileSync(report, "Retained media evidence");
  const day = run("mixed", 1, "watchdog");
  assert.equal(day.status, "partial");
  assert.deepEqual(
    day.results.map((r: { access: string }) => r.access),
    ["locked", "empty", "refused", "error", "open"],
  );
  const read = (path: string) => JSON.parse(readFileSync(join(root, "runtime", path), "utf8"));
  const log = read("logs/" + day.attemptId + ".json");
  assert.deepEqual(log.run, read("latest.json"));
  assert.equal(log.results[1].status, "complete");
  assert.equal(log.results[1].counts.failures, 0);
  assert.deepEqual(
    manifestSchema.parse(JSON.parse(readFileSync(join(others[1]!.destination, MANIFEST), "utf8")))
      .entries,
    [],
  );
  assert.equal(log.results[4].transfers.files, 1);
  assert(log.results[4].transfers.bytes > 0);
  assert.equal(day.results[4].media, undefined);
  assert.equal(readFileSync(index, "utf8"), "My index");
  assert.equal(readFileSync(report, "utf8"), "Retained media evidence");
  const requests = readFileSync(join(root, "requests.txt"), "utf8");
  assert.doesNotMatch(requests, /courses\/(?:two|shut)|ultra|player|kaltura/i);
  assert.equal(requests.match(/courses\/offline/g)?.length, 1);
  assert.equal(run("mixed", 1, "status").sites[0].access, "locked");
});

test("daily attachments defer a new video and never read the local recording tree", (t) => {
  const { run, root, entries, save } = fixture(t);
  const site = entries[0]!;
  save({ courses: [{ ...site, enabled: true }, entries[1]] });
  writeFileSync(join(site.destination, "Recordings"), "must not traverse");
  const result = run("video", 0, "watchdog");
  assert.equal(result.results[0].deferredVideos, 1);
  assert.equal(result.results[0].counts.markdown, 1);
  assert.equal(result.results[0].transfers.bytes, 0);
  assert.doesNotMatch(readFileSync(join(root, "requests.txt"), "utf8"), /bbcswebdav/);
  assert.equal(readFileSync(join(site.destination, "Recordings"), "utf8"), "must not traverse");
});

test("manual media recovery restores navigation and protects local index edits", (t) => {
  const { run, libraryRoot } = fixture(t);
  const page = join(libraryRoot, "Recordings.html");
  const key = "AB1234-TUT";
  run("refused", 1, "pull", "all");
  assert(!readFileSync(page, "utf8").includes("./two/Recordings.html"));

  assert.equal(run("repeat", 0, "pull", key).status, "complete");
  const restored = readFileSync(page, "utf8");
  assert(restored.includes("./two/Recordings.html"));
  assert.equal(run("repeat", 0, "verify", key).sites[0].status, "complete");
  writeFileSync(page, restored + "My notes");
  const blocked = run("repeat", 1, "pull", key);
  assert.equal(blocked.status, "partial");
  assert.match(blocked.index.issue, /edited copy/);
  assert.equal(readFileSync(page, "utf8"), restored + "My notes");
  renameSync(page, join(libraryRoot, "preserved.html"));
  run("repeat", 0, "pull", key);
  run("repeat", 0, "verify", key);
});

test("only explicit site keys can change the future roster and no roster change starts a pull", async (t) => {
  const { root, file, run, entries } = fixture(t);
  const original = readFileSync(file);
  for (const value of ["all", "", "AB1234,UNKNOWN", "AB1234,ab1234"])
    run("first", 1, "schedule-sites", value);
  assert.deepEqual(readFileSync(file), original);
  const on = run("first", 0, "schedule-sites", "AB1234-TUT");
  assert.deepEqual(on.enabled, ["AB1234-TUT"]);
  assert.equal(on.schedulePath, join(root, "runtime/latest.json"));
  assert(!existsSync(join(root, "requests.txt")));
  assert.equal((await loadConfig(root, file)).courses[0]!.enabled, false);
  assert.equal(run("first", 0, "watchdog").results.length, 1);
  assert.equal(run("repeat", 1, "verify", "AB1234-TUT").sites[0].media.status, "unchecked");
  assert.equal(run("first", 0, "status").due, "complete");
  const schedule = join(root, "runtime", "latest.json");
  const prior = readFileSync(schedule);
  assert.equal(run("first", 0, "pull", "AB1234").results[0].key, entries[0]!.key);
  assert.deepEqual(readFileSync(schedule), prior);
  assert.equal(run("repeat", 0, "status").sites[1].status, "complete");
  run("first", 0, "pull", "AB1234-TUT");
  assert.deepEqual(readFileSync(schedule), prior);
  assert.equal(run("repeat", 1, "status").sites[1].status, "different-attempt");
  assert.equal((await loadConfig(root, file)).courses[0]!.enabled, false);
  assert.deepEqual(run("first", 0, "schedule-sites", "off").enabled, []);
  assert.equal(run("first", 0, "status").status, "disconnected");
});

test("a visual lesson survives interruption and refuses edited figures and missing proof", (t) => {
  const { root, entries, run, save } = fixture(t);
  const tools = join(root, "tools");
  mkdirSync(tools);
  mediaFixture(tools);
  const { visualReader, calls } = visualFixture(tools);
  const folder = entries[0]!.destination;
  const title = join(folder, "Week 8 Tutorial 2026-10-06");
  const transcript = join(folder, "recordings.json");
  const report = () => JSON.parse(readFileSync(transcript, "utf8"));
  const movie = "sample tutorial";
  const hash = sha256(movie);
  const lesson = join(folder, "Recordings", hash);
  const trace: [string, string, string][] = [];
  save({ visualReader });
  writeFileSync(title + ".mp4", movie);
  writeFileSync(title + ".vtt", captions);
  writeFileSync(join(folder, "Welcome.mp4"), "orientation");
  run("stop-lesson", 42, "pull", "AB1234");
  const seal = join(lesson, "Lesson.json");
  assert(existsSync(join(lesson, "Lesson.md")));
  assert(!existsSync(seal));
  assert.equal(readFileSync(calls, "utf8"), "read\n");
  trace.push(["new", "stop after body", "interrupted"]);
  run("repeat", 0, "pull", "AB1234");
  const first = report();
  assert.equal(first.recordings.length, 1);
  const pair = first.recordings[0];
  assert.equal(pair.videoSha256, hash);
  assert.equal(pair.assets.length, 1);
  assert(existsSync(seal));
  const markdown = readFileSync(pair.markdownPath, "utf8");
  assert.match(markdown, /\\frac/);
  assert.match(markdown, /> The triangle/);
  const speech = readFileSync(pair.textPath, "utf8");
  assert.match(speech, /^The triangle/);
  assert.doesNotMatch(markdown + speech, /\d+:\d\d:\d\d/);
  const timed = JSON.parse(readFileSync(seal, "utf8")).timedTextSha256;
  const alignment = join(lesson, timed + ".txt");
  assert.match(readFileSync(alignment, "utf8"), /^\[00:00:00\]/);
  assert(markdown.includes(pair.assets[0].name));
  assert.equal(sha256(markdown), pair.markdownSha256);
  trace.push(["interrupted", "resume from captured response", first.status]);
  const check = () => run("repeat", 0, "verify", "AB1234").sites[0];
  assert.equal(check().media.lessons, 1);
  writeFileSync(title + ".vtt", captions.replace("base", "revised base"));
  run("repeat", 0, "pull", "AB1234");
  assert.deepEqual(report(), first);
  save({ visualReader, courses: [{ ...entries[0], enabled: true }, entries[1]] });
  const future = run("repeat", 0, "watchdog");
  assert.deepEqual(report(), first);
  trace.push([first.status, "changed caption and isolated schedule", future.status]);
  const figure = pair.assets[0].path;
  const original = readFileSync(figure);
  writeFileSync(figure, "personal annotation");
  const invalid = run("repeat", 1, "verify", "AB1234").sites[0];
  trace.push([future.status, "figure changed", invalid.status]);
  run("repeat", 1, "pull", "AB1234");
  assert.equal(readFileSync(figure, "utf8"), "personal annotation");
  writeFileSync(figure, original);
  const restored = run("repeat", 0, "pull", "AB1234");
  trace.push([invalid.status, "restore exact image", restored.status]);
  assert.equal(check().media.lessons, 1);
  renameSync(seal, seal + ".kept");
  const lost = run("repeat", 1, "verify", "AB1234").sites[0];
  assert.equal(lost.status, "invalid");
  trace.push([restored.status, "receipt missing", lost.status]);
  run("repeat", 1, "pull", "AB1234");
  assert(!existsSync(seal));
  renameSync(seal + ".kept", seal);
  run("repeat", 0, "pull", "AB1234");
  assert.deepEqual(report(), first);
  assert.equal(readFileSync(calls, "utf8"), "read\n");
  trace.push([lost.status, "restore receipt", report().status]);
  renameSync(alignment, alignment + ".kept");
  const missing = run("repeat", 1, "verify", "AB1234").sites[0];
  assert.equal(missing.status, "invalid");
  trace.push([first.status, "timing source missing", missing.status]);
  renameSync(alignment + ".kept", alignment);
  assert.equal(check().media.lessons, 1);
  trace.push([missing.status, "restore timing source", report().status]);
  checkChart("manual-library", "lesson", trace);
});

function linkedText(folder: string) {
  const index = readFileSync(join(folder, "Recordings.html"), "utf8");
  const href = index.match(/href="([^"]+)">Text</)?.[1];
  assert(href);
  return resolve(folder, decodeURIComponent(href));
}

test("a gallery caption preview omits private cues when no local video is available", async (t) => {
  const { root, file, run } = fixture(t);
  const site = (await loadConfig(root, file)).courses[0]!;
  const { destination } = site;
  const media = run("first", 0, "pull", "AB1234").results[0].media;
  const report = JSON.parse(readFileSync(join(destination, "recordings.json"), "utf8"));
  const id = "0_abcdefgh";
  const folder = join(destination, "Recordings", id);
  mkdirSync(folder, { recursive: true });
  const raw =
    "[00:00:08] Meet at 12:45.\n\n[00:01:00 – 00:02:00] [No captions in this interval.]\n";
  const { textPath } = await saveText(folder, raw);
  const preview = {
    id,
    title: "Tutorial",
    date: null,
    week: null,
    purpose: null,
    notes: "",
    played: true,
    streams: 1,
    assets: [],
    issues: [],
    textPath,
  };
  const refresh = () => offeringIndex(site, report, media, new Map([[id, preview]]), new Set());
  await refresh();
  const visible = linkedText(destination);
  assert.equal(
    readFileSync(visible, "utf8"),
    "Meet at 12:45.\n\n[No captions in this interval.]\n",
  );
  assert.equal(readFileSync(textPath, "utf8"), raw);
  await refresh();
  assert.equal(linkedText(destination), visible);
  writeFileSync(textPath, "Changed captions");
  await assert.rejects(refresh(), /captions changed/);
  writeFileSync(textPath, raw);
  writeFileSync(visible, "My notes");
  await assert.rejects(refresh());
  assert.equal(readFileSync(visible, "utf8"), "My notes");
  assert.equal(readFileSync(textPath, "utf8"), raw);
});

test("a manual pull reads manifest HTML embeds and links the new attached clip privately", (t) => {
  const { root, entries, run, save } = fixture(t);
  const tools = join(root, "tools");
  mkdirSync(tools);
  mediaFixture(tools);
  const { visualReader, calls } = visualFixture(tools);
  save({ visualReader, courses: [{ ...entries[0], visualLessons: false }, entries[1]] });
  const folder = entries[0]!.destination;
  const clip = "01 Week 1/01 Overview.mp4";
  for (let i = 0; i < 2; i++) {
    const { media } = run("attached", 0, "pull", "AB1234").results[0];
    assert.deepEqual(
      {
        embeds: media.embeds,
        external: media.external,
        matched: media.matched,
        ready: media.ready,
      },
      { embeds: 1, external: 2, matched: 1, ready: 0 },
    );
    const index = readFileSync(join(folder, "Recordings.html"), "utf8");
    assert.equal(index.match(/href="\.\/01%20Week%201\/01%20Overview\.mp4">Video</g)?.length, 1);
    assert.doesNotMatch(
      index,
      /Still missing a local pair|>Text<|exampleYT|api\.sg\.kaltura|ignored1/,
    );
    assert.equal(readFileSync(join(folder, clip)).subarray(4, 8).toString(), "ftyp");
    assert.equal(run("attached", 0, "verify", "AB1234").sites[0].media.pairs, 0);
  }
  const requests = readFileSync(join(root, "requests.txt"), "utf8");
  assert.equal(requests.match(/\/bbcswebdav\/one\/Overview(?:\.html)?$/gm)?.length, 2);
  assert.equal(
    requests.match(/^https:\/\/api\.sg\.kaltura\.com\/.*entry_id=0_example1$/gm)?.length,
    2,
  );
  assert(!existsSync(calls));
});

test("weekly matches a fresh extensionless clip to the embedded player without paying for a lesson", (t) => {
  const { root, entries, run, save, at } = fixture(t);
  const tools = join(root, "tools");
  mkdirSync(tools);
  mediaFixture(tools);
  const { visualReader, calls } = visualFixture(tools);
  const site = entries[0]!;
  save({ visualReader, courses: [{ ...site, enabled: true }] });
  for (const expected of [2, 0]) {
    const { media, transfers } = run("attached", 0, "weekly-due").results[0];
    assert.equal(media.embeds, 1);
    assert.equal(media.matched, 1);
    assert.equal(media.external, 2);
    assert.equal(media.ready, 0);
    assert.equal(transfers.files, expected);
    assert.match(
      readFileSync(join(site.destination, "Recordings.html"), "utf8"),
      /Overview\.mp4">Video/,
    );
    at("2026-06-13T12:00:00.000Z");
  }
  assert(!existsSync(calls));
  assert(!existsSync(join(root, "runtime", "latest.json")));
});

for (const mode of ["large", "deep"] as const) {
  test(`a ${mode} HTML attachment leaves unrelated media readable and reports partial coverage`, async (t) => {
    const { root, file, entries, run, save } = fixture(t);
    const tools = join(root, "tools");
    mkdirSync(tools);
    mediaFixture(tools);
    save({ courses: [{ ...entries[0], visualLessons: false }, entries[1]] });
    const folder = entries[0]!.destination;
    const step = "attached-" + mode;
    for (const files of [3, 0]) {
      const result = run(step, 1, "pull", "AB1234").results[0];
      assert.equal(result.status, "complete");
      assert.equal(result.verification, "passed");
      assert.equal(result.media.status, "partial");
      assert.equal(result.media.unresolved, 1);
      assert.equal(result.media.embeds, 1);
      assert.equal(result.media.matched, 1);
      assert.equal(result.transfers.files, files);

      const report = JSON.parse(readFileSync(join(folder, "recordings.json"), "utf8"));
      assert.deepEqual(report.errors, [
        "01 Week 1/01 Packed.html · " +
          (mode === "large"
            ? "HTML attachment exceeds the media scan limit."
            : "Could not read the HTML attachment for media references."),
      ]);
      const index = readFileSync(join(folder, "Recordings.html"), "utf8");
      assert.match(index, /href="\.\/01%20Week%201\/01%20Overview\.mp4">Video</);
      assert.doesNotMatch(index, /Still missing a local pair/);
      const verified = run(step, 1, "verify", "AB1234").sites[0];
      assert.equal(verified.status, "complete");
      assert.equal(verified.media.status, "partial");
    }

    const site = (await loadConfig(root, file)).courses[0]!;
    const manifest = readFileSync(join(folder, MANIFEST));
    const packed = manifestSchema
      .parse(JSON.parse(manifest.toString()))
      .entries.find((item) => item.relativePath.endsWith("/01 Packed.html"));
    assert(packed);
    const path = join(folder, packed.relativePath);
    const bytes = readFileSync(path);
    assert.equal(sha256(bytes), packed.sha256);
    if (mode === "large") assert.equal(bytes.length, 16 * 1024 * 1024 + 1);
    bytes[0] = 0;
    writeFileSync(path, bytes);
    await assert.rejects(courseMedia(site, sha256(manifest)), /changed/);
  });
}

test("course media rejects a replaced manifest before reading attachment bytes", async (t) => {
  const { root, file, run, save, entries } = fixture(t);
  const tools = join(root, "tools");
  mkdirSync(tools);
  mediaFixture(tools);
  save({ courses: [{ ...entries[0], visualLessons: false }, entries[1]] });
  run("attached", 0, "pull", "AB1234");
  const site = (await loadConfig(root, file)).courses[0]!;
  const path = join(site.destination, MANIFEST);
  const original = readFileSync(path);
  writeFileSync(path, original.toString() + " ");
  await assert.rejects(courseMedia(site, sha256(original)), /matching course manifest/);
  writeFileSync(path, original);
  const html = join(site.destination, "01 Week 1", "01 Overview.html");
  const previous = readFileSync(html, "utf8");
  writeFileSync(html, previous.replace("0_example1", "0_example2"));
  await assert.rejects(courseMedia(site, sha256(original)), /source page changed/);
  writeFileSync(html, previous);
  assert.equal((await courseMedia(site, sha256(original))).entries[0]?.id, "0_example1");
});

test("a retained pair can stay private without a model call or a missing-week alert", (t) => {
  const { root, entries, run, save } = fixture(t);
  const tools = join(root, "tools");
  mkdirSync(tools);
  mediaFixture(tools);
  const { visualReader, calls } = visualFixture(tools);
  const folder = entries[0]!.destination;
  const stem = join(folder, "Tutorial");
  const report = () => JSON.parse(readFileSync(join(folder, "recordings.json"), "utf8"));
  writeFileSync(stem + ".mp4", "retained clip");
  writeFileSync(stem + ".vtt", captions);
  run("first", 1, "pull", "AB1234");
  const saved = report().recordings[0];
  assert(saved.textSha256);
  save({ visualReader, courses: [{ ...entries[0], visualLessons: false }, entries[1]] });
  writeFileSync(join(folder, "Lecture 2.mp4"), "new clip without captions");
  writeFileSync(join(folder, "Same clip.mp4"), "new clip without captions");
  for (let i = 0; i < 2; i++) {
    run("repeat", 0, "pull", "AB1234");
    const result = report();
    assert.deepEqual(result.recordings, []);
    assert.deepEqual(result.libraryOnly, [saved]);
    assert.match(readFileSync(saved.textPath, "utf8"), /^\[\d+:\d\d:\d\d\]/);
    const visible = readFileSync(linkedText(folder), "utf8");
    assert.match(visible, /The triangle has base four/);
    assert.doesNotMatch(visible, /^\[\d+:\d\d:\d\d\]/m);
    assert.deepEqual(result.errors, []);
    const index = readFileSync(join(folder, "Recordings.html"), "utf8");
    assert.match(index, /href="\.\/Lecture%202\.mp4">Video<\/a><\/div><\/li>/);
    assert.doesNotMatch(index, /Same%20clip\.mp4/);
    assert.equal(run("repeat", 0, "verify", "AB1234").sites[0].media.pairs, 1);
    assert(!existsSync(calls));
  }
  writeFileSync(saved.textPath, "private edit");
  const bad = run("repeat", 1, "verify", "AB1234");
  assert.equal(bad.sites[0].status, "invalid");
});

test("a supplied text file and its retained copy both take precedence over audio recognition", (t) => {
  const { root, entries, run, save } = fixture(t);
  const tools = join(root, "tools");
  mkdirSync(tools);
  mediaFixture(tools);
  const { visualReader, calls } = visualFixture(tools);
  const folder = entries[0]!.destination;
  const name = join(folder, "Week 8 Tutorial 2026-10-06");
  const speech = "Multiply the base by the height. The next word is unclear.";
  writeFileSync(name + ".mp4", "first known version");
  writeFileSync(name + ".txt", speech);
  const read = () =>
    JSON.parse(readFileSync(join(folder, "recordings.json"), "utf8")).recordings[0];
  run("first", 0, "pull", "AB1234");
  const first = read();
  assert.equal(readFileSync(first.textPath, "utf8").trim(), speech);
  renameSync(name + ".txt", name + ".moved");
  save({ visualReader });
  run("repeat", 0, "pull", "AB1234");
  const next = read();
  assert.equal(next.textSha256, first.textSha256);
  assert(readFileSync(next.markdownPath, "utf8").includes("> " + speech));
  assert.equal(readFileSync(calls, "utf8"), "read\n");
});

test("weekly pins a verified edition without changing the day, including after a crash or newer manual import", (t) => {
  const { root, entries, run, save, libraryRoot } = fixture(t);
  const tools = join(root, "tools");
  mkdirSync(tools);
  mediaFixture(tools);
  const { visualReader, calls } = visualFixture(tools);
  const first = entries[0]!;
  save({
    visualReader,
    courses: [
      { ...first, enabled: true },
      { ...entries[1], enabled: true, visualLessons: false },
    ],
  });
  const path = join(first.destination, "Week 8 Tutorial 2026-10-06");
  writeFileSync(path + ".mp4", "first lesson");
  writeFileSync(path + ".vtt", captions);
  writeFileSync(join(first.destination, "Welcome.mp4"), "orientation");
  const day = run("first", 0, "watchdog");
  const read = (p: string) => readFileSync(join(root, "runtime", p), "utf8");
  const snapshot = () => read("weekly/latest.json");
  const original = read("latest.json");
  const trace: [string, string, string][] = [];
  let state = "idle";
  const move = (action: string, expected: string) => {
    const next = JSON.parse(snapshot()).status;
    assert.equal(next, expected);
    trace.push([state, action, next]);
    state = next;
  };
  const source = readFileSync(join(first.destination, MANIFEST));
  assert.equal(day.attemptId, JSON.parse(original).attemptId);
  assert(!existsSync(calls));
  assert.equal(run("stop-lesson", 42, "weekly-due"), null);
  move("stop after body", "running");
  const interrupted = run("first", 0, "status").weekly.due;
  assert.equal(interrupted, "interrupted");
  trace.push([state, "writer gone", interrupted]);
  state = interrupted;
  assert.equal(readFileSync(calls, "utf8"), "read\n");
  const result = run("first", 0, "weekly-due");
  move("reuse accepted batch", "complete");
  const accepted = snapshot();
  const weekly = JSON.parse(accepted);
  assert.equal(weekly.attemptId, result.attemptId);
  assert.equal(weekly.kind, "weekly");
  assert.equal(weekly.schemaVersion, 1);
  assert.equal(weekly.sites[0].access, "open");
  assert.equal(weekly.sites[1].status, "disabled");
  assert.equal(weekly.sites[1].recordingsSha256, null);
  const dir = "weekly/" + weekly.attemptId + "/";
  const name = dir + weekly.sites[0].siteId + ".json";
  const pinned = read(name);
  assert.equal(accepted, read(dir + "run.json"));
  assert.equal(weekly.sites[0].recordingsSha256, sha256(pinned));
  assert.equal(JSON.parse(pinned).recordings.length, 1);
  assert.equal(read("latest.json"), original);
  assert.deepEqual(readFileSync(join(first.destination, MANIFEST)), source);
  assert.equal(JSON.parse(read("weekly/status.json")).sites[0].ready, 1);
  const requests = () => readFileSync(join(root, "requests.txt"), "utf8");
  const seen = requests();
  assert.equal(run("first", 0, "weekly-due").status, "not-due");
  assert.equal(requests(), seen);
  move("same slot", "complete");
  assert.match(readFileSync(join(libraryRoot, "Recordings.html"), "utf8"), /one\/Recordings/);
  run("first", 0, "pull", first.key);
  assert.equal(readFileSync(calls, "utf8"), "read\n");
  assert.equal(snapshot(), accepted);
  const newer = run("repeat", 0, "watchdog");
  assert.notEqual(newer.attemptId, day.attemptId);
  assert.equal(snapshot(), accepted);
  move("newer day and manual import", "complete");
  assert.equal(run("locked", 1, "weekly").status, "failed");
  assert.equal(JSON.parse(snapshot()).sites[0].access, "locked");
  move("course relocked", "failed");
  assert.equal(JSON.parse(read("weekly/status.json")).sites[0].lastSuccessfulAt, weekly.finishedAt);
  assert.equal(read(name), pinned);
  assert.equal(readFileSync(calls, "utf8"), "read\n");
  assert.equal(run("repeat", 0, "weekly").results[0].media.ready, 1);
  assert.equal(readFileSync(calls, "utf8"), "read\n");
  move("course reopened", "complete");
  checkChart("watchdog-ownership", "weekly", trace);
  run("repeat", 0, "schedule-sites", "off");
  assert.equal(run("repeat", 0, "weekly").status, "disconnected");
});

test("the daily job catches up once after startup, with a separate login state and no repeated alerts", (t) => {
  const { run, save, entries, root } = fixture(t);
  save({ courses: entries.map((s) => ({ ...s, enabled: true })) });
  assert.equal(run("signin", 1, "watchdog-due").status, "failed");
  const read = () => readFileSync(join(root, "requests.txt"), "utf8");
  const calls = read();
  const dashboard = JSON.parse(readFileSync(join(root, "runtime", "daily-status.json"), "utf8"));
  assert.equal(dashboard.sites[0].access, "login");
  assert.equal(dashboard.sites[1].access, null);
  assert.equal(run("first", 0, "watchdog-due").status, "not-due");
  assert.equal(calls, read());
  assert.equal(run("first", 0, "watchdog").status, "complete");
  assert.equal(run("first", 0, "watchdog-due").status, "not-due");
});

test("a corrected video attachment keeps the previous weekly copy and prepares only the new edition", (t) => {
  const { root, save, run, entries, at } = fixture(t);
  const tools = join(root, "tools");
  mkdirSync(tools);
  mediaFixture(tools);
  const { visualReader, calls } = visualFixture(tools);
  const site = entries[0]!;
  save({ visualReader, courses: [{ ...site, enabled: true }] });
  const report = () => JSON.parse(readFileSync(join(site.destination, "recordings.json"), "utf8"));
  const digest = (stage: string) => sha256("movie " + stage);
  for (const stage of ["edition", "revised-movie"]) {
    const dir = join(site.destination, "Recordings", digest(stage));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "Reviewed.txt"), "The triangle has base four and height three.\n");
  }
  assert.equal(run("edition", 0, "watchdog").results[0].deferredVideos, 1);
  const original = run("edition", 0, "weekly-due");
  assert.equal(original.results[0].transfers.files, 1);
  const old = report().recordings[0];
  assert.equal(old.videoSha256, digest("edition"));
  const first = join(root, "runtime", "weekly", original.attemptId, sha256("one") + ".json");
  const bytes = readFileSync(first);
  assert.equal(readFileSync(calls, "utf8"), "read\n");
  at("2026-06-13T12:00:00.000Z");
  assert.equal(run("revised-movie", 0, "weekly-due").results[0].transfers.files, 1);
  assert.equal(report().recordings.length, 1);
  const newer = report().recordings[0];
  assert.equal(newer.videoSha256, digest("revised-movie"));
  assert.equal(newer.purpose, "Lecture");
  assert.equal(sha256(readFileSync(old.videoPath)), old.videoSha256);
  assert.equal(sha256(readFileSync(old.markdownPath)), old.markdownSha256);
  assert.deepEqual(readFileSync(first), bytes);
  at("2026-06-20T12:00:00.000Z");
  assert.equal(run("revised-movie", 0, "weekly-due").results[0].transfers.files, 0);
  const next = run("revised-movie", 0, "watchdog").results[0];
  assert.equal(next.deferredVideos, 1);
  assert.equal(next.transfers.files, 0);
  assert.doesNotMatch(readFileSync(join(site.destination, MANIFEST), "utf8"), /\.mp4/);
  assert.equal(report().recordings.length, 1);
  assert.equal(readFileSync(calls, "utf8"), "read\nread\n");
});

test("a lost reader turn consumes allowance, blocks repeated spending and resumes once the budget resets", (t) => {
  const { root, entries, run, save, at } = fixture(t);
  const tools = join(root, "tools");
  mkdirSync(tools);
  mediaFixture(tools);
  const { visualReader, calls } = visualFixture(tools);
  const script = readFileSync(visualReader.executable, "utf8");
  writeFileSync(
    visualReader.executable,
    script.replace("for(const e of", "process.exit(1);for(const e of"),
  );
  const site = entries[0]!;
  const budget = { runCalls: 1, runTokens: 60000, weekCalls: 1, weekTokens: 60000 };
  save({
    visualReader: { ...visualReader, budget },
    courses: [
      { ...site, enabled: true },
      { ...entries[1], enabled: true },
    ],
  });
  const movie = join(site.destination, "Week 8 Tutorial 2026-10-06");
  writeFileSync(movie + ".mp4", "interrupted");
  writeFileSync(movie + ".vtt", captions);
  const progress = () =>
    JSON.parse(readFileSync(join(site.destination, "recordings.json"), "utf8"));
  const first = run("first", 1, "weekly-due");
  assert.equal(first.status, "partial");
  assert.equal(first.results[1].media.status, "complete");
  assert.match(progress().errors[0], /reader unavailable/i);
  const state = () =>
    JSON.parse(readFileSync(join(root, "runtime", "media-usage", "2026-06-08.json"), "utf8"));
  assert.equal(state().summary.unknown, 1);
  assert.equal(state().summary.reservedTokens, 60000);
  writeFileSync(visualReader.executable, script);
  const second = run("first", 1, "pull", site.key);
  assert.equal(second.results[0].media.ready, 0);
  assert.match(progress().errors[0], /Deferred at batch .*weekly budget/);
  assert.equal(run("first", 0, "watchdog").status, "complete");
  assert.equal(readFileSync(calls, "utf8"), "read\n");
  assert.equal(state().summary.calls, 1);
  at("2026-06-14T16:00:00.000Z");
  assert.equal(run("first", 0, "pull", site.key).results[0].media.ready, 1);
  at("2026-06-20T12:00:00.000Z");
  assert.equal(run("first", 0, "weekly-due").results[0].media.ready, 1);
  assert.equal(readFileSync(calls, "utf8"), "read\nread\n");
  assert.equal(state().summary.unknown, 1);
});

test("weekly contention, stale proof, damaged snapshots and offline recovery cannot invent a success", async (t) => {
  const { run, save, root, libraryRoot, entries, at } = fixture(t);
  const { locked } = await import("../src/run.ts");
  save({ courses: [{ ...entries[0], enabled: true }, entries[1]] });
  const runtime = join(root, "runtime");
  const latest = join(runtime, "weekly/latest.json");
  await locked(libraryRoot, async () => {
    run("first", 75, "weekly-due");
    assert(!existsSync(latest));
    assert(!existsSync(join(root, "requests.txt")));
  });
  run("first", 0, "watchdog-due");
  const first = run("first", 0, "weekly-due");
  const archive = join(runtime, "weekly", first.attemptId, "run.json");
  const proof = join(runtime, "weekly", first.attemptId, sha256("one") + ".json");
  const copy = readFileSync(proof);
  assert.deepEqual(readFileSync(latest), readFileSync(archive));
  assert.equal(run("first", 0, "status").weekly.due, "complete");
  writeFileSync(proof, "{}");
  assert.equal(run("first", 0, "status").weekly.status, "invalid");
  writeFileSync(proof, copy);
  assert.equal(run("first", 0, "status").weekly.due, "complete");
  at("2026-06-13T12:10:00.000Z");
  assert.equal(run("first", 1, "status").weekly.due, "missed");
  assert.equal(run("interrupted", 42, "weekly-due"), null);
  assert.equal(run("interrupted", 42, "weekly-due"), null);
  const log = () => readFileSync(join(root, "requests.txt"), "utf8");
  const seen = log();
  run("first", 1, "weekly-due");
  await locked(runtime, async () => {
    assert.equal(run("first", 1, "status").weekly.due, "running");
    at("2026-06-14T12:10:00.000Z");
    assert.equal(run("first", 1, "status").weekly.due, "interrupted");
  });
  assert.equal(run("first", 1, "status").weekly.due, "interrupted");
  assert.equal(log(), seen);
  assert.deepEqual(readFileSync(proof), copy);
  assert.equal(run("first", 0, "weekly").status, "complete");
  assert.equal(run("first", 0, "weekly-due").status, "not-due");
  assert.deepEqual(readFileSync(proof), copy);
});
