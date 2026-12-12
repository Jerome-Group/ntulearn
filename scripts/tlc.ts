import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { sha256 } from "../src/sync/files.ts";

const jar = resolve(process.env.TLA2TOOLS_JAR ?? ".scratch/formal-tools/tla2tools.jar");
const expected = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const skill = resolve(".agents/skills/additive-publication");
if (process.argv[2] === "--install") {
  const response = await fetch(
    "https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar",
  );
  assert(response.ok, "Could not download TLC 1.7.4");
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(sha256(bytes), expected);
  mkdirSync(dirname(jar), { recursive: true });
  writeFileSync(jar, bytes, { flag: "wx", mode: 0o600 });
  console.log("Installed verified TLA+ tools", jar);
} else {
  assert.equal(sha256(readFileSync(jar)), expected, "Use the pinned TLA+ tools 1.7.4 jar");
  const java = process.env.JAVA ?? "java";
  const flags = [
    "-XX:-UsePerfData",
    "-Djava.io.tmpdir=" + tmpdir(),
    "-Xmx512m",
    "-XX:+UseParallelGC",
  ];
  const version = spawnSync(java, [...flags, "-version"], { encoding: "utf8" });
  assert.equal(version.status, 0, "Use Java 11+ or set JAVA");
  console.log(version.stderr.trim(), "tools SHA-256", expected);
  const cfg = readFileSync(join(skill, "Publication.cfg"), "utf8");
  for (const [fault, rule] of [
    ["", ""],
    ["ReplaceClaim", "FirstOccupantPreserved"],
    ["TruncateStage", "SuccessfulBytesComplete"],
  ] as const) {
    const cwd = mkdtempSync(join(tmpdir(), "publication-"));
    try {
      copyFileSync(join(skill, "Publication.tla"), join(cwd, "Publication.tla"));
      const content = fault ? cfg.replace(fault + " = FALSE", fault + " = TRUE") : cfg;
      writeFileSync(join(cwd, "Publication.cfg"), content);
      const result = spawnSync(
        java,
        [
          ...flags,
          "-cp",
          jar,
          "tlc2.TLC",
          "-workers",
          "1",
          "-fp",
          "0",
          "-seed",
          "1",
          "-config",
          "Publication.cfg",
          "Publication.tla",
        ],
        { cwd, encoding: "utf8", timeout: 120000 },
      );
      if (result.error) throw result.error;
      const log = result.stdout + result.stderr;
      console.log(log.trim());
      assert.match(log, /\d+ distinct states found/);
      if (fault) {
        assert.equal(result.status, 12, "Expected an invariant counterexample");
        assert(log.includes("Invariant " + rule + " is violated."));
        assert.match(log, /State 2:/);
        console.log("CONTROL", rule);
      } else {
        assert.equal(result.status, 0);
        assert(log.includes("Model checking completed. No error has been found."));
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }
}
