import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { initialize, invoke, mirrors } from "../../scripts/demo.ts";
import { MANIFEST, manifestSchema, receiptSchema, STATUS } from "../../src/evidence.ts";
import { scheduleSchema } from "../../src/schedule.ts";

export const start = "2026-06-10T21:01:00.000Z";
export function demo(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "importer test "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "job");
  initialize(root);
  const mirror = (n = 0) => join(root, mirrors[n] ?? assert.fail("unknown mirror"));
  function run(step: string, code = 0, args = ["watchdog"], time = start) {
    const result = invoke(root, step, args, time);
    assert.equal(result.status, code, result.stderr + result.stdout);
    assert.doesNotMatch(result.stdout + result.stderr, /x-blackboard-xsrf|fixture-secret/i);
    return result.stdout || result.stderr;
  }
  const read = (...path: string[]): unknown => JSON.parse(readFileSync(join(...path), "utf8"));
  return {
    root,
    mirror,
    run,
    receipt: (n = 0) => receiptSchema.parse(read(mirror(n), STATUS)),
    manifest: (n = 0) => manifestSchema.parse(read(mirror(n), MANIFEST)),
    latest: () => scheduleSchema.parse(read(root, "runtime", "latest.json")),
    requests: () => readFileSync(join(root, "requests.txt"), "utf8").trim().split("\n"),
  };
}
