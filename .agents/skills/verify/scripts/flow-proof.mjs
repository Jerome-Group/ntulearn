import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers";
import { runWatchdog, runWatchdogLocked } from "../../../../src/watchdog/run.mjs";
import { cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { localHealth } from "../../../../src/capabilities/health.mjs";
import { localStatus } from "../../../../src/capabilities/status.mjs";
import { openSignedInContext } from "../../../../src/ntulearn/session.mjs";
import { readCollection } from "../../../../src/ntulearn/collections.mjs";
import { searchMaterials } from "../../../../src/library/search.mjs";
import { writeWithoutReplacing } from "../../../../src/sync/files.mjs";
import { renumberFile, renumberRecoveries } from "../../../../src/sync/renumber-files.mjs";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const profile = JSON.parse(await readFile(join(root, "repo-schema.json"), "utf8"));
const owner = process.argv[2];
const fixture = await mkdtemp(join(tmpdir(), "ntulearn-flow-proof-"));
const traces = new Map();

function command(args, cwd = root, env = process.env) {
  const result = spawnSync(process.execPath, args, {
    cwd,
    env,
    encoding: "utf8",
    input: "\n",
    timeout: 60_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

function observe(flow, actual, expected) {
  assert.deepEqual(actual, expected, flow);
  const paths = traces.get(flow) ?? [];
  if (!paths.some((p) => p.join() === actual.join())) paths.push(actual);
  traces.set(flow, paths);
}

function edges(paths) {
  return [
    ...new Set(paths.flatMap((trace) => trace.slice(1).map((step, i) => `${trace[i]} -> ${step}`))),
  ].sort();
}

async function chart(flow, paths) {
  const file = profile.subsystems[owner].formal.charts[flow];
  const original = await readFile(join(root, file), "utf8");
  const actual = (source) => {
    const [header, ...lines] = source.trim().split("\n");
    assert.equal(header, "stateDiagram-v2", `Chart drift: ${flow}`);
    return lines
      .filter((line) => line.trim())
      .map((line) => {
        const match = /^\s*(\w+) --> (\w+)\s*$/.exec(line);
        assert(match, `Chart drift: ${flow}: unexpected syntax ${line}`);
        return `${match[1]} -> ${match[2]}`;
      })
      .sort();
  };
  const expected = edges(paths);
  const agreement = (source) => assert.deepEqual(actual(source), expected, `Chart drift: ${flow}`);
  agreement(original);
  assert.throws(() => agreement(original.replace(/^\s+\w+ --> \w+[^\n]*\n/m, "")), /Chart drift/);
  assert.throws(() => agreement(original + "    Ready --> Unsupported\n"), /Chart drift/);
  assert.throws(() => agreement(original + "Ready --> Unsupported\n"), /Chart drift/);
  assert.throws(() => agreement(original + "    Ready --> [*]\n"), /Chart drift/);
  console.log(`CONTROL omitted-chart-edge-${flow}`);
  console.log(`CONTROL unsupported-chart-edge-${flow}`);
  console.log(
    JSON.stringify({
      flow,
      paths,
      edges: expected,
      controls: ["omitted-chart-edge", "unsupported-chart-edge"],
    }),
  );
}

async function proveStatus() {
  for (let mode = 0; mode <= 0o777; mode++) {
    const result = await localHealth({
      nodeVersion: process.versions.node,
      load: async () => ({ profilePath: "profile", courses: [] }),
      inspect: async (path) => {
        assert.equal(path, "profile");
        return { isDirectory: () => true, isSymbolicLink: () => false, mode };
      },
    });
    const check = (id) => result.checks.find((item) => item.id === id).status;
    assert.equal(check("session-metadata"), mode === 0o700 ? "passed" : "failed");
    assert.equal(check("session-validity"), "unrun");
  }
  console.log(
    JSON.stringify({ owner, cases: 512, rule: "Only 0700 passes the directory permission check" }),
  );
  const config = { statePath: join(fixture, "state.json"), courses: [{ destination: fixture }] };
  const instant = Date.parse("2026-10-02T00:00:00.000Z");
  const at = (hours) => new Date(instant + hours * 3_600_000).toISOString();
  const severity = ["passed", "blocked", "failed"];
  const outcomes = { complete: 0, running: 1, missing: 1, partial: 2, failed: 2 };
  let cases = 0;
  for (const status of Object.keys(outcomes)) {
    for (const age of [-72, -48, -1, 1]) {
      const receipt = {
        schemaVersion: 1,
        producer: "ntulearn",
        status,
        startedAt: at(age),
        finishedAt: status === "running" ? null : at(age),
        lastSuccessfulAt: status === "complete" ? at(age) : null,
        counts: { downloaded: 0, skipped: 0, markdown: 0, uncopied: 0, failures: 0 },
        unread: status === "partial" ? ["announcements"] : [],
      };
      const receiptRank =
        status === "missing" ? 1 : Math.max(outcomes[status], age > 0 ? 2 : age < -48 ? 1 : 0);
      for (const verdict of ["green", "yellow", "red", "invalid"]) {
        for (const offset of [-72, -48, -1, 1]) {
          const digest = { verdict, timestamp: at(offset) };
          const digestRank =
            offset > 0 || verdict === "invalid" || verdict === "red"
              ? 2
              : offset < -48 || verdict === "yellow"
                ? 1
                : 0;
          const result = await localStatus({
            root,
            load: async () => config,
            now: () => new Date(instant),
            read: async (path) =>
              path.endsWith("latest.json")
                ? { status: "passed", value: digest }
                : status === "missing"
                  ? { status: "blocked" }
                  : { status: "passed", value: receipt },
          });
          assert.deepEqual(
            result.checks.map((c) => c.status),
            [severity[receiptRank], severity[digestRank]],
          );
          assert.equal(result.status, severity[Math.max(receiptRank, digestRank)]);
          assert.equal(
            result.checks[0].evidence[age > 0 && status !== "missing" ? "invalid" : status],
            1,
          );
          assert.equal(result.evidence.upstreamCompleteness, "unrun");
          cases++;
        }
      }
    }
  }
  console.log(
    JSON.stringify({ owner, cases, rule: "Failure dominates blocked and passed evidence" }),
  );
}

function proveSearch() {
  const limits = {
    passagesPerDocument: 2,
    passagesPerSearch: 3,
    contextCodePoints: 1,
    previewCodePoints: 2,
  };
  const words = ["", "a", "Aa", "baA", "aaa", "aAaA", "bb"];
  let cases = 0;
  for (const left of words)
    for (const right of words) {
      const pages = [left, right].map((value, i) => ({
        course: String(i),
        path: "notes.md",
        text: { state: "read", value },
      }));
      for (const query of ["a", "aa", "b", "z"])
        for (const course of ["", "0", "1"]) {
          let remaining = 3;
          const expected = [];
          for (const page of pages) {
            if (course && course !== page.course) continue;
            const matches = [...page.text.value.matchAll(new RegExp(query, "gi"))];
            if (!matches.length) continue;
            const starts = matches.slice(0, Math.min(2, remaining)).map((m) => m.index);
            remaining -= starts.length;
            expected.push([page.course, matches.length, starts]);
          }
          const actual = searchMaterials(pages, { query, course, limits });
          assert.deepEqual(
            actual.map((p) => [p.course, p.occurrences.total, p.passages.map((hit) => hit.start)]),
            expected,
          );
          cases++;
        }
    }
  console.log(
    JSON.stringify({
      owner,
      cases,
      rule: "Non-overlapping passages respect course and both result limits",
    }),
  );
}

async function proveLibrary() {
  proveSearch();
  const destination = join(fixture, "library");
  const config = join(fixture, "library.json");
  await cp(join(root, "src"), join(fixture, "src"), { recursive: true });
  const content = "# Synthetic source\nNeedle in a bounded page.\n";
  await mkdir(destination);
  await writeFile(join(destination, "Page.md"), content);
  await writeFile(
    config,
    JSON.stringify({
      profilePath: join(fixture, "runtime", "absent-profile"),
      statePath: join(fixture, "runtime", "absent-state.json"),
      courses: [{ key: "AB1234", courseId: "_fixture_1", destination }],
    }),
  );
  for (const [configPath, needle, expected] of [
    [config, "Needle", "Results"],
    [config, "absent", "Empty"],
    [join(fixture, "missing.json"), "Needle", "Refused"],
  ]) {
    const observed = command(["src/cli.mjs", "library", "--query", needle], fixture, {
      ...process.env,
      NTULEARN_CONFIG_PATH: configPath,
    });
    const result = JSON.parse(observed.stdout);
    assert.equal(observed.status, expected === "Refused" ? 2 : 0, observed.stdout);
    observe(
      "library",
      ["Request", observed.status === 2 ? "Refused" : result.matchCount ? "Results" : "Empty"],
      ["Request", expected],
    );
    assert(!observed.stdout.includes("_fixture_1"));
  }
  const recovery = ["Request"];
  for (const body of ["x".repeat(256 * 1024 + 1), content]) {
    await writeFile(join(destination, "Page.md"), body);
    const scan = command(["src/cli.mjs", "library", "--query", "Needle"], fixture, {
      ...process.env,
      NTULEARN_CONFIG_PATH: config,
    });
    const value = JSON.parse(scan.stdout);
    assert.equal(scan.status, body === content ? 0 : 1);
    recovery.push(
      value.status === "partial" ? "Partial" : value.matchCount === 1 ? "Results" : "Empty",
    );
  }
  observe("library", recovery, ["Request", "Partial", "Results"]);
  await proveReader(config);
  assert.equal(await readFile(join(destination, "Page.md"), "utf8"), content);
  await assert.rejects(stat(join(fixture, "runtime", "absent-profile")), { code: "ENOENT" });
}

async function proveReader(config) {
  const second = join(fixture, "second");
  await mkdir(second);
  await writeFile(join(second, "Notes.md"), "Needle twice. Needle.");
  const settings = JSON.parse(await readFile(config, "utf8"));
  settings.courses.push({ key: "CD5678", courseId: "_two_1", destination: second });
  await writeFile(config, JSON.stringify(settings));
  const html = command(["src/cli.mjs", "library", "--html", "--query", "Needle"], fixture, {
    ...process.env,
    NTULEARN_CONFIG_PATH: config,
  });
  assert.equal(html.status, 0, html.stderr);
  const file = join(fixture, "desk.html");
  await writeFile(file, html.stdout);
  const url = pathToFileURL(file).href;
  const browser = await chromium.launch({
    channel: "chrome",
    args: ["--disable-background-networking"],
  });
  try {
    const context = await browser.newContext({ offline: true, serviceWorkers: "block" });
    const errors = [];
    await context.route("**/*", (route) => {
      if (route.request().url() === url) return route.continue();
      errors.push(route.request().url());
      return route.abort();
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(5000);
    const click = (name) => page.getByRole("button", { name, exact: true }).click();
    const query = page.getByRole("searchbox");
    const trace = [];
    async function record() {
      const ids = await page
        .locator("#readers article")
        .evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")));
      if (await page.locator("#query-error").isVisible()) trace.push("Paused");
      else if (!ids[0]) trace.push("Browse");
      else if (ids.length === 1) trace.push("Read");
      else trace.push(ids[0].includes("CD5678") ? "Compare" : "Swapped");
      return ids;
    }
    await page.goto(url);
    await record();
    const a = "CD5678 / Notes.md",
      b = "AB1234 / Page.md";
    await click("Read " + a);
    assert.deepEqual(await record(), ["Primary source " + a]);
    await click("Compare " + b);
    await click("Add " + a + " to queue");
    await click("Add " + b + " to queue");
    await click("Next occurrence in Notes.md");
    await page.getByRole("combobox", { name: "Course" }).selectOption("AB1234");
    assert.match(await page.locator("#readers").innerText(), /Occurrence 2 of 2/);
    assert.deepEqual(await record(), ["Primary source " + a, "Comparison source " + b]);
    await query.fill("x".repeat(257));
    await record();
    await query.fill("need");
    assert.match(await page.locator("#readers").innerText(), /Occurrence 1 of 2/);
    await record();
    await click("Move up Page.md");
    assert.equal(
      await page.locator("#queue-read-0").getAttribute("aria-label"),
      "Read queued " + b,
    );
    await click("Move down Page.md");
    await click("Open next queued page");
    assert.deepEqual(await record(), ["Primary source " + b, "Comparison source " + a]);
    await click("Remove comparison");
    assert.deepEqual(await record(), ["Primary source " + b]);
    await page.reload();
    await record();
    assert.equal(await page.locator("#queue li").count(), 0);
    assert.deepEqual(errors, []);
    observe("reader", trace, [
      "Browse",
      "Read",
      "Compare",
      "Paused",
      "Compare",
      "Swapped",
      "Read",
      "Browse",
    ]);
  } finally {
    await browser.close();
  }
}

async function proveSession() {
  const original = chromium.launchPersistentContext;
  try {
    for (const mode of ["ready", "failed", "cleanup-failed", "encoded"]) {
      const trace = ["Request"];
      const encoded = mode === "encoded";
      const profilePath = join(fixture, encoded ? "not%20owned" : mode);
      let open = false;
      let token;
      chromium.launchPersistentContext = async () => {
        trace.push("Opening");
        open = true;
        return {
          pages: () => [
            {
              on: (_name, capture) => {
                token = capture;
              },
              goto: async () => {
                if (mode !== "ready") throw new Error("fixture startup failure");
                token({ headers: () => ({ "x-blackboard-xsrf": "local-fixture" }) });
              },
              waitForURL: async () => {},
            },
          ],
          close: async () => {
            if (mode === "cleanup-failed") throw new Error("fixture close failure");
            open = false;
          },
        };
      };
      if (mode === "ready") {
        const context = await openSignedInContext(profilePath);
        assert.equal(context.token, "local-fixture");
        assert.equal(open, true);
        trace.push("Ready");
        await context.context.close();
      } else {
        await assert.rejects(openSignedInContext(profilePath), (error) => {
          assert.equal(
            open,
            mode === "cleanup-failed",
            "A failed startup must settle or report uncertainty",
          );
          if (encoded) assert.match(error.message, /URL-encoded/);
          if (mode === "cleanup-failed") assert.equal(error.code, "NTULEARN_BROWSER_CLEANUP");
          trace.push(encoded ? "Refused" : open ? "Unconfirmed" : "Closed");
          return true;
        });
      }
      const end = {
        ready: "Ready",
        failed: "Closed",
        "cleanup-failed": "Unconfirmed",
        encoded: "Refused",
      };
      observe(
        "session",
        trace,
        encoded ? ["Request", end[mode]] : ["Request", "Opening", end[mode]],
      );
    }
  } finally {
    chromium.launchPersistentContext = original;
  }
}

async function campus() {
  const dir = join(fixture, "campus");
  const destination = join(dir, "Drive", "Course");
  const state = join(dir, "state");
  const config = join(dir, "config.json");
  await mkdir(join(dir, "Drive"), { recursive: true });
  await cp(join(root, "src"), join(dir, "src"), { recursive: true });
  await symlink(join(root, "node_modules"), join(dir, "node_modules"), "dir");
  await writeFile(
    config,
    JSON.stringify({
      profilePath: join(dir, "profile"),
      statePath: join(state, "state.json"),
      driveMountPath: dir,
      courses: [{ key: "AB1234", courseId: "_one_1", destination }],
    }),
  );
  const run = async (name, scenario = "normal", code = 0) => {
    const log = join(dir, "sessions");
    await writeFile(log, "");
    const result = command(["src/cli.mjs", name], dir, {
      ...process.env,
      NTULEARN_CONFIG_PATH: config,
      NTULEARN_SCENARIO: scenario,
      NODE_OPTIONS: "--import=" + new URL("./campus.mjs", import.meta.url).href,
    });
    assert.equal(result.status, code, result.stdout + result.stderr);
    const sessions = (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(sessions.length, name === "watchdog" ? 2 : 1);
    for (const events of sessions)
      assert.equal(events.at(-1), "Closed", "Every browser must settle");
    return {
      sessions,
      stderr: result.stderr,
      data: name === "login" ? result.stdout : result.stdout && JSON.parse(result.stdout),
    };
  };
  return { run, destination, state };
}

async function proveMemberships() {
  const { run } = await campus();
  const login = await run("login");
  assert.match(login.data, /Press Enter.*Session page:/s);
  observe("session", ["Login", ...login.sessions[0]], ["Login", "Opening", "Closed"]);
  for (const cycle of [false, true]) {
    const {
      sessions: [events],
      data,
      stderr,
    } = await run("discover", cycle ? "cycle" : "normal", cycle ? 1 : 0);
    assert.deepEqual(events.slice(2, -1), [
      "/learn/api/v1/users/me",
      "/learn/api/v1/users/student/memberships",
      "/next",
    ]);
    const trace = ["Request", ...events.slice(0, 2), "ReadingMemberships"];
    if (cycle) assert.match(stderr, /pagination is invalid/);
    else
      assert.deepEqual(
        data.map((c) => [c.id, c.available]),
        [
          ["_one_1", "Yes"],
          ["_two_1", null],
        ],
      );
    trace.push(data ? "Courses" : "PaginationRefused", events.at(-1));
    observe("session", trace, [
      "Request",
      "Opening",
      "Ready",
      "ReadingMemberships",
      cycle ? "PaginationRefused" : "Courses",
      "Closed",
    ]);
  }
  const choices = ["", "/a", "/b", "https://outside.invalid/"];
  for (const a of choices)
    for (const b of choices) {
      const next = { "/a": a, "/b": b };
      const seen = [];
      const read = readCollection(async (path) => {
        seen.push(path);
        return { results: [path], paging: { nextPage: next[path] } };
      }, "/a");
      if (a === "" || (a === "/b" && b === ""))
        assert.deepEqual((await read).results, a ? ["/a", "/b"] : ["/a"]);
      else await assert.rejects(read, /pagination is invalid/);
      assert.deepEqual(seen, a === "/b" ? ["/a", "/b"] : ["/a"]);
    }
}

async function proveImport() {
  const { run, destination } = await campus();
  const receipt = async () =>
    JSON.parse(await readFile(join(destination, "Sync status.json"), "utf8"));
  const trace = ["Configured"];
  const missing = await run("verify", "normal", 1);
  assert.match(missing.stderr, /npm run sync/);
  assert.equal(missing.data.present, 0);
  trace.push(missing.data.complete ? "Verified" : "Missing");
  const partial = await run("sync", "unread");
  assert.deepEqual(partial.data.courses[0].unread, ["announcements"]);
  assert.equal(partial.data.courses[0].markdownWritten, 2);
  trace.push((await receipt()).status);
  const first = join(destination, "01 Reading.md");
  const contents = await readFile(first, "utf8");
  assert.match(contents, /Original notes/);
  const repeat = await run("sync");
  assert.equal(repeat.data.courses[0].reusedFiles, 2);
  assert.equal(repeat.data.courses[0].markdownWritten, 0);
  trace.push((await receipt()).status);
  const moved = await run("renumber", "moved");
  const second = join(destination, "02 Reading.md");
  await assert.rejects(stat(first), { code: "ENOENT" });
  assert.equal(await readFile(second, "utf8"), contents);
  trace.push(moved.data.renamed === 1 ? "Renumbered" : "Kept");
  await writeFile(second, "Personal annotation");
  const conflict = await run("sync", "moved", 1);
  assert.equal(conflict.data.courses[0].failures[0].code, "SOURCE_PUBLICATION_CONFLICT");
  assert.equal((await receipt()).status, "partial");
  trace.push(
    (await readFile(second, "utf8")) === "Personal annotation" ? "EditRetained" : "Overwritten",
  );
  const audit = await run("verify", "moved");
  assert.equal(audit.data.present, 2);
  trace.push(audit.data.complete ? "Present" : "Missing");
  observe("import", trace, [
    "Configured",
    "Missing",
    "partial",
    "complete",
    "Renumbered",
    "EditRetained",
    "Present",
  ]);
}

async function proveCustody() {
  await proveImport();
  for (const occupied of [null, "accepted", "different"]) {
    const path = join(fixture, `publish-${occupied}`);
    if (occupied) await writeFile(path, occupied);
    const actual = ["Request"];
    try {
      actual.push((await writeWithoutReplacing(path, "accepted")) ? "Published" : "Identical");
    } catch (error) {
      assert.equal(error.code, "SYNC_FILE_CONFLICT");
      actual.push("Conflict");
    }
    observe("publication", actual, [
      "Request",
      !occupied ? "Published" : occupied === "accepted" ? "Identical" : "Conflict",
    ]);
    assert.equal(await readFile(path, "utf8"), occupied ?? "accepted");
  }

  const proof = {
    kind: "walk-bytes",
    bytes: 1,
    sha256: createHash("sha256").update("A").digest("hex"),
  };
  for (const situation of ["owned", "occupied", "unproved"]) {
    const destination = join(fixture, situation);
    await mkdir(destination);
    const from = join(destination, "old.md");
    const to = join(destination, "new.md");
    const source = situation === "unproved" ? "B" : "A";
    await writeFile(from, source);
    if (situation === "occupied") await writeFile(to, "student edit");
    const outcome = await renumberFile({ destination, from, to, proof });
    const actual = { moved: "Moved", kept: "Kept", recovery: "Recovery" };
    const expected = { owned: "Moved", occupied: "Kept", unproved: "Recovery" };
    observe("renumber", ["Request", actual[outcome.kind]], ["Request", expected[situation]]);
    if (situation === "owned") assert.equal(await readFile(to, "utf8"), source);
    else {
      assert.equal(await readFile(from, "utf8"), source);
      if (situation === "occupied") assert.equal(await readFile(to, "utf8"), "student edit");
      else {
        await assert.rejects(stat(to), { code: "ENOENT" });
        assert.equal((await renumberRecoveries(destination)).length, 1);
      }
    }
  }
  const result = command([".agents/skills/additive-publication/scripts/check.mjs", "--self-test"]);
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /model-replace: FirstOccupantPreserved/);
  assert.match(result.stdout, /model-truncate: SuccessfulBytesComplete/);
  console.log("CONTROL replacement-claim");
  console.log("CONTROL truncation-stage");
}

const mutations = {
  "local-health-status": {
    name: "future-receipt",
    source: "src/capabilities/status.mjs",
    old: "!isValidImportStatus(receipt.value, observedAt.toISOString())",
    next: "!receipt.value",
    test: "test/capability-status.test.mjs",
    witness: "status rejects future receipts",
  },
  "offline-library": {
    name: "accept-unmatched-page",
    source: "src/library/search.mjs",
    old: "if (!material.path.toLowerCase().includes(needle) && !total) return [];",
    next: "if (!material.path.toLowerCase().includes(needle) && !total) return [material];",
    test: "test/library-cli.test.mjs",
    witness: "real library CLI lists, searches and exports",
  },
  "session-discovery": {
    name: "skip-startup-cleanup",
    source: "src/ntulearn/session.mjs",
    old: "await context.close();",
    next: "await Promise.resolve();",
    test: "test/session.test.mjs",
    witness: "startup operation failure distinguishes confirmed close",
    occurrence: 1,
  },
  custody: {
    name: "admit-unproved-bytes",
    source: "src/sync/renumber-files.mjs",
    old: "if (!(await matchesProof(handle, proof)))",
    next: "if (!(await matchesProof(handle, proof)) && false)",
    test: "test/renumber-files.test.mjs",
    witness: "replacement before capture refuses unproved bytes",
  },
  watchdog: {
    name: "retry-identity-provider-stall",
    source: "src/watchdog/run.mjs",
    old: "if ([sync, verify].some(identityProviderSignInStalled)) return false;",
    next: "if ([sync, verify].some(identityProviderSignInStalled)) return true;",
    test: "test/watchdog-run.test.mjs",
    witness: "does not retry an identity-provider sign-in stall during sync",
  },
};

async function proveMutation(control = mutations[owner]) {
  const args = [
    "--test",
    "--test-reporter=tap",
    "--test-name-pattern",
    control.witness,
    control.test,
  ];
  const pristine = command(args);
  assert.equal(pristine.status, 0, pristine.stdout + pristine.stderr);
  assert.match(pristine.stdout, /# pass [1-9]/);
  const copy = join(fixture, control.name);
  await mkdir(copy);
  for (const entry of ["src", "test", "package.json"]) {
    await cp(join(root, entry), join(copy, entry), { recursive: true });
  }
  await symlink(join(root, "node_modules"), join(copy, "node_modules"), "dir");
  const path = join(copy, control.source);
  const old = await readFile(path, "utf8");
  const parts = old.split(control.old);
  const position = control.occurrence ?? 0;
  assert.equal(parts.length, position + 2, "Control edit must match its exact source");
  parts[position] += control.next + parts.splice(position + 1, 1)[0];
  await writeFile(path, parts.join(control.old));
  const broken = command(args, copy);
  assert.equal(broken.status, 1, broken.stdout + broken.stderr);
  assert.match(broken.stdout, new RegExp(`not ok [0-9]+ - ${control.witness}`));
  assert.match(broken.stdout, /AssertionError|ERR_ASSERTION/);
  console.log(`CONTROL ${control.name}`);
  console.log(
    JSON.stringify({ control: control.name, witness: control.witness, exit: broken.status }),
  );
}

const signInStall =
  "NTULearn sign-in is still at the identity provider after 60s: https://sso.example.edu/adfs/ls/. Run: npm run login";
const watchdogReport = { courses: [], complete: true };
const watchdogReplies = {
  ok: { exitCode: 0, signal: null, timedOut: false, report: watchdogReport, stderr: "" },
  stall: { exitCode: 1, signal: null, timedOut: false, report: null, stderr: signInStall },
  crash: {
    exitCode: 1,
    signal: null,
    timedOut: false,
    report: null,
    stderr: "child failed\nafter error\n",
  },
  timeout: { exitCode: 1, signal: "SIGKILL", timedOut: true, report: null, stderr: "after kill\n" },
};

function modelWatchdog(input) {
  const trace = ["Scheduled"];
  const attempts = [];
  const waits = [];
  let terminal = "PublishedExhausted";
  function settle(step, outcome) {
    trace.push(step);
    if (outcome === "timeout") trace.push("Terminating");
    if (outcome === "crash") trace.push("ChildError");
    trace.push("Settled");
    return watchdogReplies[outcome];
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    const sync = input.sync(attempt);
    const verify = sync === "ok" ? input.verify : null;
    attempts.push({
      attempt,
      sync: settle("Running", sync),
      verify: verify && settle("Verifying", verify),
    });
    const outcome = verify ?? sync;
    if (outcome === "ok") terminal = "PublishedGreen";
    if (outcome === "stall") terminal = "PublishedSignInRequired";
    if (outcome === "ok" || outcome === "stall" || attempt === 3) break;
    trace.push("Retry");
    waits.push(15 * 60 * 1000);
  }
  return { trace: [...trace, terminal], attempts, waits };
}

function watchdogChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  return child;
}

async function readWatchdogRun(state, digest) {
  assert.deepEqual(JSON.parse(await readFile(join(state, "latest.json"), "utf8")), digest);
  assert.match(digest.runLog, /^logs\/[^/]+\.json$/);
  const run = JSON.parse(await readFile(join(state, digest.runLog), "utf8"));
  assert.equal(run.finishedAt, digest.timestamp);
  assert.deepEqual(run.verdict, { verdict: digest.verdict, message: digest.message });
  return run;
}

async function proveLockedWatchdog(config, input) {
  const trace = ["Scheduled"];
  const waits = [];
  let attempts = 0;
  let active;
  function close(child, code, signal = null) {
    child.stdout.end();
    child.stderr.end();
    child.emit("close", code, signal);
  }
  const runner = {
    node: process.execPath,
    argumentsFor: (name) => [name],
    spawn(_program, [action], { detached }) {
      assert.equal(active, undefined, "Previous command must close before the next command");
      assert.equal(detached, true, "Watchdog commands need their own process group");
      assert(["sync", "verify"].includes(action));
      const outcome = action === "sync" ? input.sync(++attempts) : input.verify;
      trace.push(action === "sync" ? "Running" : "Verifying");
      const child = watchdogChild();
      child.pid = 10_000 + trace.length;
      active = child;
      child.once("close", () => {
        active = undefined;
        trace.push("Settled");
      });
      if (outcome === "crash") {
        process.nextTick(() => {
          trace.push("ChildError");
          child.emit("error", new Error("child failed"));
          setImmediate(() => {
            child.stderr.write("after error\n");
            close(child, 1);
          });
        });
      } else if (outcome !== "timeout") {
        process.nextTick(() => {
          if (outcome === "ok") child.stdout.write(JSON.stringify(watchdogReport));
          else child.stderr.write(signInStall);
          close(child, outcome === "ok" ? 0 : 1);
        });
      }
      return child;
    },
    killProcessGroup(pid) {
      const child = active;
      assert.equal(pid, child.pid);
      trace.push("Terminating");
      setImmediate(() => {
        child.stderr.write("after kill\n");
        close(child, null, "SIGKILL");
      });
    },
  };
  const digest = await runWatchdogLocked({
    config: { ...config, statePath: join(input.state, "state.json") },
    root,
    runner,
    wait: async (delay) => {
      assert.equal(active, undefined, "Retries require child settlement");
      trace.push("Retry");
      waits.push(delay);
    },
  });
  assert.equal(active, undefined, "Publication requires child settlement");
  const run = await readWatchdogRun(input.state, digest);
  if (digest.verdict === "green") trace.push("PublishedGreen");
  else if (digest.verdict === "red") {
    if (/sign-in stalled at the identity provider.*npm run login/.test(digest.message)) {
      trace.push("PublishedSignInRequired");
    } else if (/^crash\/timeout after 3 attempts/.test(digest.message)) {
      trace.push("PublishedExhausted");
    }
  }
  const expected = modelWatchdog(input);
  const reply = (command) => {
    if (command === null) return null;
    const { exitCode, signal, timedOut, report, stderr } = command;
    return { exitCode, signal, timedOut, report, stderr };
  };
  assert.deepEqual(waits, expected.waits);
  assert.equal(run.attempts, expected.attempts.length);
  assert.deepEqual(
    run.attemptResults.map(({ attempt, sync, verify }) => ({
      attempt,
      sync: reply(sync),
      verify: reply(verify),
    })),
    expected.attempts,
  );
  observe("watchdog", trace, expected.trace);
  return digest;
}

async function proveWatchdog() {
  const site = await campus();
  const { data: current } = await site.run("watchdog");
  const currentRun = await readWatchdogRun(site.state, current);
  assert.equal(currentRun.timeoutMs, 1_200_000, "default attempt budget in the locked run");
  assert.equal(currentRun.attempts, 1);
  assert.equal(currentRun.verify.report.complete, true);
  observe(
    "watchdog",
    ["Scheduled", current.verdict === "green" ? "CopyVerified" : "Failed"],
    ["Scheduled", "CopyVerified"],
  );
  const driveMountPath = join(fixture, "drive");
  const config = { driveMountPath, watchdogTimeoutMs: 10 };
  const refusedTrace = ["Scheduled"];
  const refusedState = join(fixture, "watchdog-refused");
  const refused = await runWatchdog({
    config: { ...config, statePath: join(refusedState, "state.json") },
    root,
    runner: { lock: () => assert.fail("An absent mount must refuse before taking the lock") },
  });
  const refusedRun = await readWatchdogRun(refusedState, refused.digest);
  assert.equal(refused.exitCode, 1);
  assert.equal(refused.digest.verdict, "red");
  assert.equal(refusedRun.preChecks.driveMount.present, false);
  assert.equal(refusedRun.attempts, 0);
  refusedTrace.push("Refused");
  observe("watchdog", refusedTrace, ["Scheduled", "Refused"]);
  await mkdir(driveMountPath);

  const priorState = join(fixture, "watchdog-ready");
  const prior = await proveLockedWatchdog(config, {
    state: priorState,
    sync: () => "ok",
    verify: "ok",
  });
  for (const failures of [1, 2, 3]) {
    await proveLockedWatchdog(config, {
      state: join(fixture, `watchdog-timeout-${failures}`),
      sync: (attempt) => (attempt <= failures ? "timeout" : "ok"),
      verify: "ok",
    });
  }
  await proveLockedWatchdog(config, {
    state: join(fixture, "watchdog-crash"),
    sync: (attempt) => (attempt === 1 ? "crash" : "ok"),
    verify: "ok",
  });
  for (const stage of ["sync", "verify"]) {
    await proveLockedWatchdog(config, {
      state: join(fixture, `watchdog-stall-${stage}`),
      sync: () => (stage === "sync" ? "stall" : "ok"),
      verify: stage === "verify" ? "stall" : "ok",
    });
  }

  function runWithLockReply(state, exitCode, trace) {
    return runWatchdog({
      config: { ...config, statePath: join(state, "state.json") },
      root,
      runner: {
        lock(path) {
          assert.equal(path, join(state, "watchdog.lock"));
          return { command: "synthetic-lock", argumentsFor: [] };
        },
        spawn(command) {
          assert.equal(command, "synthetic-lock");
          trace.push("CheckingLock");
          const child = watchdogChild();
          child.once("close", () => trace.push("LockSettled"));
          process.nextTick(() => {
            child.stdout.end();
            child.emit("close", exitCode, null);
          });
          return child;
        },
      },
    });
  }
  const busyTrace = ["Scheduled"];
  const busyState = join(fixture, "watchdog-busy");
  const skipped = await runWithLockReply(busyState, 75, busyTrace);
  assert.equal(skipped.exitCode, 0);
  assert.equal(skipped.digest.verdict, "yellow");
  const skippedRun = await readWatchdogRun(busyState, skipped.digest);
  assert.equal(skippedRun.preChecks.lockHeld, true);
  assert.equal(skippedRun.attempts, 0);
  busyTrace.push("Skipped");
  observe("watchdog", busyTrace, ["Scheduled", "CheckingLock", "LockSettled", "Skipped"]);

  const failedTrace = ["Scheduled"];
  const latestPath = join(priorState, "latest.json");
  const priorLogPath = join(priorState, prior.runLog);
  const priorLatest = await readFile(latestPath, "utf8");
  const priorLog = await readFile(priorLogPath, "utf8");
  assert.equal(prior.verdict, "green");
  await assert.rejects(
    runWithLockReply(priorState, 1, failedTrace),
    /locked process exited 1 without a valid digest.*Inspect this run's stderr/,
  );
  assert.equal(await readFile(latestPath, "utf8"), priorLatest);
  assert.equal(await readFile(priorLogPath, "utf8"), priorLog);
  failedTrace.push("ReplyRefused");
  observe("watchdog", failedTrace, ["Scheduled", "CheckingLock", "LockSettled", "ReplyRefused"]);
}

const proofs = {
  "local-health-status": proveStatus,
  "offline-library": proveLibrary,
  "session-discovery": async () => {
    await proveSession();
    await proveMemberships();
  },
  custody: proveCustody,
  watchdog: proveWatchdog,
};
try {
  assert(proofs[owner], "Supply a formal subsystem from the verification profile");
  await proofs[owner]();
  assert.deepEqual(
    [...traces.keys()].sort(),
    Object.keys(profile.subsystems[owner].formal.charts ?? {}).sort(),
    "Replay every registered flow",
  );
  for (const [flow, paths] of traces) await chart(flow, paths);
  await proveMutation();
  if (owner === "session-discovery") {
    await proveMutation({
      name: "discard-membership-pages",
      source: "src/ntulearn/collections.mjs",
      old: 'path = page.paging?.nextPage ?? "";',
      next: 'path = "";',
      test: "test/reader.test.mjs",
      witness: "course list follows membership pages",
    });
  }
} finally {
  await rm(fixture, { recursive: true, force: true });
}
