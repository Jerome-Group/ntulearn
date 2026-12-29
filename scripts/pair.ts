import { sha256 } from "../src/sync/files.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { manifestSchema, MANIFEST } from "../src/evidence.ts";

import { visualFixture, captions } from "../test/support/board.ts";
const [path, mode] = process.argv.slice(2);
assert(!mode || mode === "--lesson");
assert(path && isAbsolute(path) && !existsSync(path), "Choose a new absolute scratch directory");
mkdirSync(path, { mode: 0o700 });
const root = realpathSync(path);
const campus = new URL("../test/support/campus.ts", import.meta.url);
const cli = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
for (const edition of ["first", "revised", "future", "mixed", "outage", "unchanged"]) {
  const scheduledEdition = !["first", "revised"].includes(edition);
  let clock = scheduledEdition ? "2026-12-04T21:01:00.000Z" : "2026-12-11T21:01:00.000Z";
  const target = join(root, edition);
  const profilePath = join(target, "profile");
  const libraryRoot = join(target, "NTULearn Library");
  const config = join(target, "courses.json");
  const courses = ["one", "two"].map((courseId, i) => ({
    courseId,
    key: i ? "AB1234-TUT" : "AB1234",
    module: "Y1S1/AB1234",
    enabled: false,
    destination: join(libraryRoot, "AY2026-27", "S1", i ? "AB1234-TUT two" : "AB1234 one"),
  }));
  for (const p of [profilePath, ...courses.map((s) => s.destination)])
    mkdirSync(p, { recursive: true, mode: 0o700 });
  for (const c of courses)
    writeFileSync(join(c.destination, ".ntulearn-site"), sha256(c.courseId) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  const fixture = mode ? visualFixture(target) : null;
  const lesson = join(courses[1]!.destination, "Week 8 Tutorial 2026-10-06");
  function addLesson() {
    const film = spawnSync("ffmpeg", [
      "-v",
      "error",
      "-nostdin",
      "-f",
      "lavfi",
      "-i",
      "nullsrc=s=400x300:r=2,geq=lum='if(between(X,40,360)*between(Y,30,270)*gte(Y,0.75*(X-40)+30),80,220)':cb=128:cr=128",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=330:sample_rate=16000",
      "-t",
      "8",
      "-c:v",
      "libx264",
      "-threads",
      "1",
      "-c:a",
      "aac",
      lesson + ".mp4",
    ]);
    assert.equal(film.status, 0, String(film.stderr));
    writeFileSync(lesson + ".vtt", captions);
  }
  if (fixture && edition !== "unchanged") addLesson();
  writeFileSync(
    config,
    JSON.stringify(
      {
        profilePath,
        statePath: join(target, "runtime", "state.json"),
        driveMountPath: target,
        libraryRoot,
        visualReader: fixture?.visualReader,
        courses,
      },
      null,
      2,
    ) + "\n",
    { flag: "wx", mode: 0o600 },
  );
  function run(step: string, command: string, ...args: string[]) {
    const child = spawnSync(process.execPath, ["--import", campus.href, cli, command, ...args], {
      env: {
        ...process.env,
        NTULEARN_CONFIG_PATH: config,
        NTULEARN_SCENARIO: step,
        NTULEARN_CLOCK: clock,
      },
      encoding: "utf8",
      timeout: 30000,
    });
    assert.equal(
      child.status,
      ["locked", "signin"].includes(step) ? 1 : 0,
      child.stderr + child.stdout,
    );
    console.log(edition, command, child.stdout.trim());
    return JSON.parse(child.stdout);
  }
  const start = run("tutorial", "pull", "all");
  assert.deepEqual(
    start.results.map((r: { transfers: { files: number } }) => r.transfers.files),
    [1, 1],
  );
  assert(!existsSync(join(target, "runtime", "latest.json")));
  const lessonFile = join(courses[1]!.destination, "recordings.json");
  const read = () => JSON.parse(readFileSync(lessonFile, "utf8")).recordings[0];
  let initial = fixture ? read() : null;
  if (fixture && edition !== "unchanged") {
    assert(initial?.markdownSha256 && initial.assets.length === 1);
    writeFileSync(lesson + ".vtt", captions.replace("triangle", "blue triangle"));
    run("tutorial", "pull", "all");
    assert.deepEqual(read(), initial);
  }
  if (edition === "revised") {
    const change = run("correction", "pull", "all");
    assert.deepEqual(
      change.results.map((r: { transfers: { files: number } }) => r.transfers.files),
      [1, 0],
    );
    const same = run("correction", "pull", "all");
    assert.deepEqual(
      same.results.map((r: { transfers: { files: number } }) => r.transfers.files),
      [0, 0],
    );
  }
  if (scheduledEdition) {
    run("tutorial", "schedule-sites", "AB1234,AB1234-TUT");
    if (edition === "unchanged") {
      run("tutorial", "watchdog");
      if (fixture) addLesson();
    }
    clock = "2026-12-05T12:00:00.000Z";
    const step =
      edition === "mixed"
        ? "locked"
        : edition === "outage"
          ? "signin"
          : edition === "unchanged"
            ? "tutorial"
            : "correction";
    const weekly = run(step, "weekly-due");
    assert.equal(
      weekly.status,
      edition === "mixed" ? "partial" : edition === "outage" ? "failed" : "complete",
    );
    assert.equal(run("tutorial", "weekly-due").status, "not-due");
    const weeklyPath = join(target, "runtime", "weekly", "latest.json");
    const receipt = readFileSync(weeklyPath);
    assert.deepEqual(
      receipt,
      readFileSync(join(target, "runtime", "weekly", weekly.attemptId, "run.json")),
    );
    if (edition === "unchanged" && fixture) {
      initial = read();
      assert(initial?.markdownSha256);
    }
    clock = "2026-12-11T21:01:00.000Z";
    const scheduled = run(step, "watchdog-due");
    assert.equal(scheduled.status, weekly.status);
    if (edition === "unchanged")
      assert.deepEqual(
        scheduled.results.map((r: { transfers: { files: number } }) => r.transfers.files),
        [0, 0],
      );
    assert.equal(run("tutorial", "watchdog-due").status, "not-due");
    assert.deepEqual(receipt, readFileSync(weeklyPath));
    if (edition === "outage" || edition === "mixed") continue;
    const status = run(step, "status");
    assert.equal(status.attemptId, scheduled.attemptId);
    assert.equal(status.weekly.attemptId, weekly.attemptId);
    assert.equal(status.due, "complete");
  }
  run(["first", "unchanged"].includes(edition) ? "tutorial" : "correction", "verify", "all");
  if (fixture) {
    assert.deepEqual(read(), initial);
    assert.equal(readFileSync(fixture.calls, "utf8"), "read\n");
  }
  const file = join(courses[0]!.destination, MANIFEST);
  const item = manifestSchema
    .parse(JSON.parse(readFileSync(file, "utf8")))
    .entries.find((e) => e.kind === "attachment");
  assert(item?.relativePath.includes("Tutorial 07"));
  assert.equal(existsSync(join(target, "runtime", "latest.json")), scheduledEdition);
}
