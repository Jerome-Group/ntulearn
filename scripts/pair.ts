import { sha256 } from "../src/sync/files.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { manifestSchema, MANIFEST } from "../src/evidence.ts";

const [path] = process.argv.slice(2);
assert(path && isAbsolute(path) && !existsSync(path), "Choose a new absolute scratch directory");
mkdirSync(path, { mode: 0o700 });
const root = realpathSync(path);
const campus = new URL("../test/support/campus.ts", import.meta.url);
const cli = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
for (const edition of ["first", "revised", "future"]) {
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
  writeFileSync(
    config,
    JSON.stringify(
      {
        profilePath,
        statePath: join(target, "runtime", "state.json"),
        driveMountPath: target,
        libraryRoot,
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
        NTULEARN_CLOCK: "2026-12-11T21:01:00.000Z",
      },
      encoding: "utf8",
      timeout: 30000,
    });
    assert.equal(child.status, 0, child.stderr + child.stdout);
    console.log(edition, command, child.stdout.trim());
    return JSON.parse(child.stdout);
  }
  const start = run("tutorial", "pull", "all");
  assert.deepEqual(
    start.results.map((r: { transfers: { files: number } }) => r.transfers.files),
    [1, 1],
  );
  assert(!existsSync(join(target, "runtime", "latest.json")));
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
  if (edition === "future") {
    run("tutorial", "schedule-sites", "AB1234,AB1234-TUT");
    const scheduled = run("correction", "watchdog");
    assert.equal(scheduled.status, "complete");
    const status = run("correction", "status");
    assert.equal(status.attemptId, scheduled.attemptId);
    assert.equal(status.due, "complete");
  }
  run(edition === "first" ? "tutorial" : "correction", "verify", "all");
  const file = join(courses[0]!.destination, MANIFEST);
  const item = manifestSchema
    .parse(JSON.parse(readFileSync(file, "utf8")))
    .entries.find((e) => e.kind === "attachment");
  assert(item?.relativePath.includes("Tutorial 07"));
  assert.equal(existsSync(join(target, "runtime", "latest.json")), edition === "future");
}
