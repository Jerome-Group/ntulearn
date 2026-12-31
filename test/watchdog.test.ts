import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { locked, runImport } from "../src/run.ts";
import {
  health,
  inventory,
  morning,
  outcome,
  scheduleSchema,
  status,
  type Schedule,
} from "../src/schedule.ts";
import { demo, start } from "./support/demo.ts";
import { checkChart } from "./support/flow.ts";

test("no false green across every zero-to-four-site outcome, including refused-only", () => {
  type Row = Schedule["sites"][number];
  let cases = 0;
  function explore(rows: Row[]) {
    const expected = rows.filter((r) => r.status !== "excluded");
    const any = expected.some((r) => r.status === "complete");
    const all = expected.every((r) => r.status === "complete");
    assert.equal(outcome(rows), !any ? "failed" : all ? "complete" : "partial");
    cases++;
    if (rows.length < 4)
      for (const status of [
        "excluded",
        "pending",
        "complete",
        "partial",
        "failed",
        "refused",
      ] as const)
        explore([
          ...rows,
          { siteId: String(rows.length), destinationSha256: String(rows.length), status },
        ]);
  }
  explore([]);
  assert.equal(cases, 1555);
});

test("Singapore checks use scheduled start, never yesterday's late finish or a future claim", async (t) => {
  const { root, run, latest } = demo(t);
  const config = await loadConfig(root, "courses.json");
  const due = Date.parse("2026-06-10T21:00:00.000Z");
  const when = (minutes: number) => new Date(due + minutes * 60000);
  assert.equal(morning(inventory(config), when(29)), "pending");
  assert.equal(morning(inventory(config), when(30)), "missed");
  run("first");
  const complete = latest();
  const old = { ...complete, startedAt: when(-1).toISOString() };
  assert.equal(morning(old, when(30)), "missed");
  assert.equal(morning(complete, when(0)), "future");
  assert.equal(morning({ ...complete, finishedAt: when(5).toISOString() }, when(2)), "future");
  assert.equal(morning(complete, when(3)), "complete");
  assert.equal(morning(complete, when(1441)), "pending");
  assert.equal(morning(complete, when(1470)), "missed");
  run("repeat", 0, undefined, when(42).toISOString());
  assert.match(run("repeat", 0, ["status"], when(43).toISOString()), /catch-up/);
  assert.equal(
    (await status({ ...config, courses: config.courses.slice(1) }, when(43))).due,
    "configuration-changed",
  );
  assert(!scheduleSchema.safeParse({ ...complete, sites: [] }).success);
});

test("manual ownership skips the watchdog, a second watchdog cannot overwrite, manual success cannot refresh it", async (t) => {
  const { root, run, latest } = demo(t);
  await locked(join(root, "profile"), async () => {
    assert.match(run("first", 1), /Another run/);
    assert.equal(latest().status, "skipped");
  });
  const skipped = latest().status;
  run("first");
  const prior = latest();
  await locked(join(root, "runtime"), async () => {
    assert.match(run("repeat", 75), /skipped/);
    assert.deepEqual(latest(), prior);
  });
  const settled = latest().status;
  run("revised", 0, ["sync", "AB1234"]);
  assert.deepEqual(latest(), prior);
  assert.match(run("repeat", 1, ["status"]), /different-attempt/);
  const report = await status(await loadConfig(root, "courses.json"), new Date(start));
  checkChart("watchdog-ownership", "watchdog", [
    ["unrun", "manual writer", skipped],
    [skipped, "scheduled retry", prior.status],
    [prior.status, "second watchdog blocked", settled],
    [settled, "manual sync", report.sites[0]?.status ?? "missing"],
  ]);
  assert.match(run("repeat", 0, ["sync", "CD5678"]), /"status":"complete"/);
  assert.match(run("repeat", 0, ["verify", "CD5678"]), /"verified":2/);
  assert.deepEqual(latest(), prior);
  assert.match(run("repeat", 1, ["sync", "unknown"]), /Unknown/);
});

test("killed writer leaves running evidence until a fresh retry acquires both locks", (t) => {
  const { run, latest, receipt } = demo(t);
  run("first");
  run("interrupted", 42);
  assert.equal(latest().status, "running");
  assert.equal(receipt().status, "running");
  assert.equal(receipt().lastSuccessfulAt, start);
  assert.equal(latest().attemptId, receipt().attemptId);
  assert.match(run("repeat", 1, ["status"], "2026-06-10T21:31:00.000Z"), /interrupted/);
  run("recovered", 0, undefined, "2026-06-10T21:32:00.000Z");
  assert.match(run("repeat", 0, ["status"], "2026-06-10T21:33:00.000Z"), /catch-up/);
});

test("no work and missing mount stay visible without opening the browser", async (t) => {
  const { root, latest } = demo(t);
  const config = await loadConfig(root, "courses.json");
  for (const invalid of [{ ...config, driveMountPath: join(root, "not-mounted") }]) {
    const result = await runImport(invalid, true);
    assert.equal(result.ok, false);
    assert.equal(latest().status, "failed");
    assert.equal(latest().sites.length, invalid.courses.length);
    assert(!existsSync(join(root, "not-mounted")));
  }
  const configPath = join(root, "courses.json");
  const text = readFileSync(configPath, "utf8");
  const [one, two] = config.courses;
  assert(one && two);
  for (const invalid of [
    text.replace(two.destination, one.destination + "/nested"),
    text.replace(two.courseId, one.courseId),
    text.replace('"enabled":true', '"enabled":"false"'),
  ]) {
    writeFileSync(configPath, invalid);
    await assert.rejects(loadConfig(root, "courses.json"));
  }
});

test("old schedules are unverified and a regular file cannot be a mirror", async (t) => {
  const { root, run } = demo(t);
  const config = await loadConfig(root, "courses.json");
  writeFileSync(
    join(root, "runtime/latest.json"),
    JSON.stringify({ timestamp: start, verdict: "green", runLog: "last" }),
  );
  assert.match(run("first", 1, ["status"]), /Legacy schedule/);
  const target = join(root, "Modules/occupied");
  writeFileSync(target, "original");
  const [one] = config.courses;
  assert(one);
  const check = await health({ ...config, courses: [{ ...one, destination: target }] });
  assert.equal(check.ok, false);
  assert.equal(check.sites[0]?.status, "unavailable");
});

test("timeout closes the owned browser once and settles a failed attempt before reuse", (t) => {
  const { run, latest, receipt, requests } = demo(t);
  assert.match(run("timeout", 1), /timed out/);
  assert.deepEqual(requests(), [
    "open",
    "/learn/api/v1/users/me",
    "/learn/api/v1/users/synthetic/memberships",
    "/learn/api/v1/courses/one",
    "close",
  ]);
  assert.equal(receipt().status, "failed");
  assert.equal(latest().status, "failed");
  assert.deepEqual(
    latest().sites.map((s) => s.status),
    ["failed", "pending", "excluded"],
  );
  run("first", 0, undefined, "2026-06-10T21:22:00.000Z");
  assert.equal(latest().status, "complete");
});

test("disconnected means no browser, attempt, stale alarm or implicit enrollment", async (t) => {
  const { root } = demo(t);
  const file = join(root, "courses.json");
  const raw = JSON.parse(readFileSync(file, "utf8"));
  for (const site of raw.courses) delete site.enabled;
  writeFileSync(file, JSON.stringify(raw));
  const config = await loadConfig(root, "courses.json");
  assert.equal(config.courses.filter((c) => c.enabled).length, 0);
  const before = join(root, "runtime/latest.json");
  assert.equal((await runImport(config, true)).status, "disconnected");
  assert.equal(existsSync(before), false);
  assert.equal((await health(config)).ok, true);
  writeFileSync(before, "retired receipt");
  assert.equal((await status(config)).status, "disconnected");
  assert.equal(existsSync(join(root, "requests.txt")), false);
});

test("locked, opened, re-locked and revised sites retain every edition and retry once", (t) => {
  const { run, requests, receipt, manifest, mirror } = demo(t);
  const read = (step: string, code = 0) => JSON.parse(run(step, code)).results[0];
  const locked = read("locked", 1);
  assert.equal(locked.access, "locked");
  assert.equal(receipt().status, "refused");
  assert(!requests().some((s) => s.includes("/courses/one")));
  const first = read("first");
  assert.equal(first.counts.downloaded, 1);
  const pdf = manifest().entries.find((e) => e.kind === "attachment")!;
  const baseline = readFileSync(join(mirror(), pdf.relativePath));
  const closed = read("locked", 1);
  assert.equal(closed.access, "locked");
  assert.equal(receipt().manifestSha256, null);
  assert(receipt().lastSuccessfulAt);
  const next = read("revised");
  assert.equal(next.counts.downloaded, 1);
  assert.notEqual(manifest().entries.find((e) => e.kind === "attachment")?.sha256, pdf.sha256);
  assert.deepEqual(readFileSync(join(mirror(), pdf.relativePath)), baseline);
  const same = read("repeat");
  assert.equal(same.counts.skipped, 1);
  assert.equal(requests().filter((x) => x.includes("/bbcswebdav/one/")).length, 2);
  checkChart("watchdog-ownership", "access", [
    ["pending", "membership closed", locked.access],
    [locked.access, "opens", first.access],
    [first.access, "relocks", closed.access],
    [closed.access, "reopens with revision", next.access],
    [next.access, "no change", same.access],
  ]);
  const signIn = JSON.parse(run("signin", 1));
  assert.equal(signIn.results.length, 1);
  assert.equal(signIn.results[0].access, "login");
  assert.equal(signIn.results[0].needsLogin, true);
});

test("empty daily listings complete, but disappearing sources or unread feeds stay partial", (t) => {
  const { run, receipt, manifest, latest, mirror } = demo(t);
  const trace: [string, string, string][] = [];
  const read = (step: string, code: number, args?: string[]) => JSON.parse(run(step, code, args));

  const manual = read("empty-course", 1, ["sync", "AB1234"]);
  assert.equal(manual.results[0].status, "partial");
  const first = read("empty-course", 0);
  assert.equal(first.status, "complete");
  for (const [n, result] of first.results.entries()) {
    assert.equal(result.access, "empty");
    assert.equal(result.status, "complete");
    assert.equal(result.counts.failures, 0);
    assert.equal(receipt(n).attemptId, first.attemptId);
    assert.equal(receipt(n).verification, "passed");
    assert.deepEqual(Object.values(receipt(n).counts), [0, 0, 0, 0, 0]);
    assert.deepEqual(manifest(n).entries, []);
  }
  assert.equal(latest().attemptId, first.attemptId);
  assert.equal(read("empty-course", 0, ["status"]).status, "complete");
  assert.equal(read("empty-course", 0, ["verify", "AB1234"]).ok, true);
  trace.push(["pending", "empty listing", first.results[0].status]);

  const unread = read("empty-unread", 1);
  assert.equal(unread.results[0].status, "partial");
  assert.deepEqual(unread.results[0].unread, ["announcements"]);
  trace.push([first.results[0].status, "unread feed", unread.results[0].status]);
  const recovered = read("empty-folders", 0);
  assert.equal(recovered.results[0].access, "empty");
  assert.deepEqual(manifest().entries, []);
  trace.push([unread.results[0].status, "empty feed recovered", recovered.results[0].status]);

  const populated = read("first", 0);
  assert.equal(populated.results[0].access, "open");
  const previous = receipt().lastSuccessfulAt;
  const pdf = manifest().entries.find((entry) => entry.kind === "attachment")!;
  const contents = readFileSync(join(mirror(), pdf.relativePath));
  const gone = read("empty-course", 1);
  assert.equal(gone.results[0].status, "partial");
  assert.equal(gone.results[0].access, "open");
  assert.equal(gone.results[0].counts.failures, 1);
  trace.push([populated.results[0].status, "sources disappear", gone.results[0].status]);
  const retry = read("empty-course", 1);
  assert.equal(retry.results[0].status, "partial");
  assert.equal(retry.results[0].access, "open");
  assert.equal(receipt().lastSuccessfulAt, previous);
  assert.deepEqual(readFileSync(join(mirror(), pdf.relativePath)), contents);
  trace.push([gone.results[0].status, "empty retry", retry.results[0].status]);
  const restored = read("first", 0);
  assert.equal(restored.results[0].counts.skipped, 1);
  trace.push([retry.results[0].status, "sources return", restored.results[0].status]);
  checkChart("watchdog-ownership", "empty-listing", trace);
});

test("a legacy receipt also blocks empty success after migration and retry", (t) => {
  const { run, receipt, mirror } = demo(t);
  run("empty-course", 1, ["sync", "AB1234"]);
  const legacy = readFileSync(new URL("fixtures/import-status-v1.json", import.meta.url));
  writeFileSync(join(mirror(), "Sync status.json"), legacy);
  for (const now of ["2026-12-30T21:01:00.000Z", "2026-12-31T21:01:00.000Z"]) {
    const result = JSON.parse(run("empty-course", 1, ["watchdog"], now));
    assert.equal(result.results[0].status, "partial");
    assert.equal(result.results[0].counts.failures, 1);
    assert.equal(result.results[1].status, "complete");
    assert.equal(receipt().lastSuccessfulAt, "2026-09-08T00:01:00.000Z");
  }
  assert.deepEqual(readFileSync(join(mirror(), "Legacy sync status.json")), legacy);
});

test("a legacy course-summary count alone permits verified empty daily success", (t) => {
  const { run, receipt, manifest, mirror } = demo(t);
  run("empty-course", 1, ["sync", "AB1234"]);
  const legacy = JSON.parse(
    readFileSync(new URL("fixtures/import-status-v1.json", import.meta.url), "utf8"),
  );
  legacy.counts = { downloaded: 0, skipped: 0, markdown: 1, uncopied: 0, failures: 0 };
  writeFileSync(join(mirror(), "Sync status.json"), JSON.stringify(legacy));
  const daily = JSON.parse(run("empty-course", 0, ["watchdog"], "2026-12-30T21:01:00.000Z"));
  assert.equal(daily.results[0].access, "empty");
  assert.equal(receipt().status, "complete");
  assert.deepEqual(manifest().entries, []);
});

test("Singapore due slots catch up across a missed Saturday and a sleeping morning", async () => {
  const { slot } = await import("../src/jobs.ts");
  const sat = "2026-12-05T12:00:00.000Z";
  const morning = "2026-12-04T21:00:00.000Z";
  for (let n = 0; n < 366; n++) {
    for (const [kind, anchor, days] of [
      ["daily", morning, 1],
      ["weekly", sat, 7],
    ] as const) {
      const time = Date.parse(anchor) + Math.floor(n / days) * days * 86400000;
      assert.equal(slot(kind, new Date(time - 1)), new Date(time - days * 86400000).toISOString());
      assert.equal(slot(kind, new Date(time)), new Date(time).toISOString());
      assert.equal(slot(kind, new Date(time + days * 86400000 - 1)), new Date(time).toISOString());
    }
  }
});
