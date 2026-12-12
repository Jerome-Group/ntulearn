import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scheduleSchema } from "../src/schedule.ts";

const campus = new URL("../test/support/campus.ts", import.meta.url);
const entry = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));

export const mirrors = ["Modules/Y1S1/AB1234/NTULearn", "Modules/Y1S1/AB1234/NTULearn Extra"];
function paths(root: string) {
  return {
    profilePath: join(root, "profile"),
    statePath: join(root, "runtime", "state.json"),
    driveMountPath: root,
    courses: ["one", "two", "parked"].map((courseId, i) => ({
      key: ["AB1234", "AB1234-TUT", "CD5678"][i],
      courseId,
      destination: join(root, mirrors[i] ?? "Modules/Y1S1/CD5678/NTULearn"),
      enabled: i < 2,
    })),
  };
}

export function initialize(root: string) {
  assert(isAbsolute(root), "Supply a new absolute directory");
  mkdirSync(root, { mode: 0o700 });
  const canonical = realpathSync(root);
  for (const name of ["profile", ...mirrors, "runtime"])
    mkdirSync(join(canonical, name), { mode: 0o700, recursive: true });
  writeFileSync(join(canonical, "courses.json"), JSON.stringify(paths(canonical)) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
}

export function invoke(root: string, step: string, args = ["watchdog"], time?: string) {
  const canonical = realpathSync(root);
  const config = join(canonical, "courses.json");
  assert.equal(
    readFileSync(config, "utf8"),
    JSON.stringify(paths(canonical)) + "\n",
    "Use a dedicated demo directory",
  );
  for (const name of ["profile", ...mirrors, "runtime"])
    assert(
      lstatSync(join(canonical, name)).isDirectory() &&
        realpathSync(join(canonical, name)) === join(canonical, name),
    );
  return spawnSync(process.execPath, ["--import", campus.href, entry, ...args], {
    encoding: "utf8",
    timeout: 30000,
    input: "\n",
    env: {
      ...process.env,
      NTULEARN_CONFIG_PATH: config,
      NTULEARN_SCENARIO: step,
      NTULEARN_CLOCK: time ?? "",
    },
  });
}

if (import.meta.main) {
  const [step, root, time, ...other] = process.argv.slice(2);
  assert(
    root &&
      step &&
      ["first", "revised", "refused", "unread", "recovered", "repeat"].includes(step) &&
      !other.length,
    "Use demo <first|revised|refused|unread|recovered|repeat> ABSOLUTE_ROOT [ISO_TIME]",
  );
  if (time) assert.equal(new Date(time).toISOString(), time);
  if (step === "first") initialize(root);
  const result = invoke(root, step, ["watchdog"], time);
  const failed = step === "refused" || step === "unread";
  assert.equal(result.status, failed ? 1 : 0, result.stderr + result.stdout);
  const run = scheduleSchema.parse(
    JSON.parse(readFileSync(join(root, "runtime", "latest.json"), "utf8")),
  );
  assert.equal(
    run.status,
    step === "refused" ? "partial" : step === "unread" ? "failed" : "complete",
  );
  assert(run.attemptId && result.stdout.includes(run.attemptId));
  process.stdout.write(result.stdout);
}
