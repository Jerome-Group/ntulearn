import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { accessSync, constants, globSync, lstatSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { parseArgs } from "node:util";
import schema from "../repo-schema.json" with { type: "json" };
import { checkNative, land, verify } from "./delivery.ts";

const areas = Object.entries(schema.subsystems);
function text(path: string) {
  assert(
    !path.startsWith("/") && !path.split("/").includes("..") && lstatSync(path).isFile(),
    "Expected a repository file: " + path,
  );
  return readFileSync(path, "utf8");
}

function checkMap() {
  assert.equal(schema.schema_version, 1);
  assert.equal(schema.proof_version, 1);
  assert.equal(schema.profile, "lightweight");
  assert(
    schema.user_choice.owner &&
      schema.user_choice.reference &&
      text("README.md").includes("## Verification profile"),
  );
  Object.values(schema.capabilities).forEach(text);
  const index = text(schema.capabilities.feature_map);
  const sources = new Set(globSync("src/**/*.{ts,mjs}"));
  assert.deepEqual(
    globSync("{src,scripts,test,.agents}/**/*.{js,cjs,mjs}"),
    ["src/cli.mjs"],
    "Use TypeScript for maintained code",
  );
  assert.equal(
    text("src/cli.mjs").trim(),
    'import "./cli.ts";',
    "Keep the deployed entry point a launch shim",
  );
  const tests = new Set(globSync("test/*.test.ts"));
  for (const [name, { journey, formal, behavior }] of areas) {
    assert(index.includes("[" + name + "](" + name + ".md)"));
    [journey, formal.skill, formal.suite, formal.chart].forEach(text);
    assert.deepEqual(behavior.slice(0, 2), ["node", "--test"]);
    assert(behavior.includes(formal.suite) && formal.controls.length > 0);
    for (const test of behavior.slice(2))
      assert(tests.delete(test), "Unregistered or duplicate suite: " + test);
    for (const path of text(formal.bindings).trim().split("\n")) {
      const files = lstatSync(path).isDirectory() ? globSync(path + "/**/*.ts") : [path];
      assert(files.length, "Empty source binding: " + path);
      for (const file of files) {
        text(file);
        sources.delete(file);
      }
    }
  }
  const { publication, model, config } = schema.subsystems.custody.formal;
  [publication, model, config].forEach(text);
  assert.deepEqual(
    [...sources, ...tests],
    [],
    "Bind every product source and suite in repo-schema.json",
  );
}

function exercise(name: string | undefined, formal: boolean) {
  const selected = areas.filter(([key]) => !name || name === key);
  assert(selected.length, "Choose a name from bin/ntulearn-agent features");
  const tests = selected.flatMap(([, area]) => area.behavior.slice(2));
  const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...tests], {
    encoding: "utf8",
    timeout: 120_000,
  });
  process.stdout.write(result.stdout ?? "");
  process.stderr.write(result.stderr ?? "");
  if (result.error) throw result.error;
  assert.equal(result.status, 0, "A native journey or negative control failed");
  checkNative(
    result.stdout,
    selected.flatMap(([, area]) => area.formal.controls),
  );
  if (formal && (!name || name === "custody"))
    execFileSync(process.execPath, ["scripts/tlc.ts"], { stdio: "inherit" });
}

const [action, ...args] = process.argv.slice(2);
const help =
  "Use features, feature NAME, doctor, schema, drive [NAME], formal [NAME], verify --base SHA --output ABS, or land --pr N --proof ABS/report.json [--apply].";
checkMap();
if (action === "verify" || action === "land") {
  const { values } = parseArgs({
    args,
    options: {
      base: { type: "string" },
      output: { type: "string" },
      proof: { type: "string" },
      pr: { type: "string" },
      apply: { type: "boolean" },
      "template-tree": { type: "string" },
    },
  });
  const template = values["template-tree"];
  if (action === "verify") {
    assert(values.base && values.output && !values.apply && !values.proof && !values.pr, help);
    verify(values.base, values.output, template);
  } else {
    assert(values.pr && values.proof && !values.base && !values.output, help);
    await land(values.pr, values.proof, !!values.apply, template);
  }
} else {
  const [name, ...others] = args;
  assert(!others.length && (!name || ["drive", "formal", "feature"].includes(action ?? "")), help);
  switch (action) {
    case "doctor":
      accessSync(tmpdir(), constants.W_OK);
      await Promise.all([import("playwright"), import("turndown")]);
      execFileSync("sh", [
        "-ec",
        'command -v mkfifo && command -v "$1"',
        "doctor",
        process.platform === "darwin" ? "/usr/bin/lockf" : "flock",
      ]);
      console.log({
        node: process.version,
        platform: process.platform,
        profile: schema.profile,
        live: "unchecked",
      });
      break;
    case "features":
      console.log(text(schema.capabilities.feature_map));
      break;
    case "feature": {
      const area = areas.find(([key]) => key === name)?.[1];
      assert(area, help);
      console.log(text(area.journey));
      break;
    }
    case "schema":
      console.log(JSON.stringify(schema, null, 2));
      break;
    case "drive":
    case "formal":
      exercise(name, action === "formal");
      break;
    default:
      throw new Error(help);
  }
}
