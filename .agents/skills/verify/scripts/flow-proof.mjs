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
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { localStatus } from "../../../../src/capabilities/status.mjs";
import { openSignedInContext } from "../../../../src/ntulearn/session.mjs";
import { NtulearnReader } from "../../../../src/ntulearn/reader.mjs";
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
  paths.push(actual);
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
  const config = { statePath: join(fixture, "state.json"), courses: [] };
  const instant = Date.parse("2026-10-02T00:00:00.000Z");
  let cases = 0;
  for (const verdict of ["green", "yellow", "red", "invalid"]) {
    for (const offset of [-72, -48, -1, 1]) {
      const value = { verdict, timestamp: new Date(instant + offset * 3_600_000).toISOString() };
      const result = await localStatus({
        root,
        load: async () => config,
        now: () => new Date(instant),
        read: async () => ({ status: "passed", value }),
      });
      const expected =
        offset > 0 || verdict === "invalid" || verdict === "red"
          ? "failed"
          : offset < -48 || verdict === "yellow"
            ? "blocked"
            : "passed";
      assert.equal(
        result.checks.find(({ id }) => id === "watchdog-digest").status,
        expected,
        "Digest admission requires a valid fresh green verdict",
      );
      assert.equal(result.evidence.upstreamCompleteness, "unrun");
      cases++;
    }
  }
  console.log(JSON.stringify({ owner, cases, rule: "Valid fresh green digest alone passes" }));
}

async function proveLibrary() {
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
  assert.equal(await readFile(join(destination, "Page.md"), "utf8"), content);
  await assert.rejects(stat(join(fixture, "runtime", "absent-profile")), { code: "ENOENT" });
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

async function proveMemberships() {
  for (const repeated of [false, true]) {
    const seen = [];
    const first = [{ course: { id: "_first_1", effectiveAvailability: { available: "Yes" } } }, {}];
    const reader = new NtulearnReader(async (path) => {
      seen.push(path);
      if (path.endsWith("/users/me")) return { id: "synthetic-student" };
      if (path.includes("/memberships?"))
        return { results: first, paging: { nextPage: "/next-memberships" } };
      assert.equal(path, "/next-memberships");
      return {
        results: [{ course: { id: "_second_1" } }],
        paging: repeated ? { nextPage: path } : {},
      };
    });
    const trace = ["Ready", "ReadingMemberships"];
    if (repeated) {
      await assert.rejects(reader.listCourses(), /pagination is invalid/);
      trace.push("PaginationRefused");
    } else {
      const courses = await reader.listCourses();
      assert.deepEqual(
        courses.map(({ id, available }) => [id, available]),
        [
          ["_first_1", "Yes"],
          ["_second_1", null],
        ],
      );
      trace.push("Courses");
    }
    assert.equal(seen.length, 3);
    observe("session", trace, [
      "Ready",
      "ReadingMemberships",
      repeated ? "PaginationRefused" : "Courses",
    ]);
  }
}

async function proveCustody() {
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

async function proveWatchdog() {
  const driveMountPath = join(fixture, "drive");
  const config = {
    driveMountPath,
    statePath: join(fixture, "watchdog", "state.json"),
    watchdogTimeoutMs: 10,
  };
  const refused = await runWatchdog({
    config,
    root,
    runner: { spawn: () => assert.fail("Absent mount must refuse before launching a child") },
  });
  assert.equal(refused.exitCode, 1);
  assert.equal(refused.digest.verdict, "red");
  observe("watchdog", ["Scheduled", "Refused"], ["Scheduled", "Refused"]);
  await mkdir(driveMountPath);

  for (const scenario of ["ready", "stall", "timeout", "recovery"]) {
    const trace = ["Scheduled"];
    let child;
    let pid = 10_000;
    let open = false;
    let attempts = 0;
    function close(code, signal) {
      trace.push("Settled");
      open = false;
      child.stdout.end();
      child.stderr.end();
      child.emit("close", code, signal);
    }
    const runner = {
      node: process.execPath,
      argumentsFor: (name) => [name],
      spawn(_program, [action]) {
        assert.equal(open, false);
        assert(["sync", "verify"].includes(action));
        open = true;
        if (action === "sync") attempts++;
        trace.push(action === "sync" ? "Running" : "Verifying");
        child = new EventEmitter();
        child.pid = ++pid;
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        if (scenario === "stall") {
          process.nextTick(() => {
            child.stderr.write(
              "NTULearn sign-in is still at the identity provider after 60s: https://sso.example.edu/adfs/ls/. Run: npm run login",
            );
            close(1, null);
          });
        } else if (scenario === "ready" || (scenario === "recovery" && attempts > 1)) {
          process.nextTick(() => {
            child.stdout.write(JSON.stringify({ courses: [], complete: true }));
            close(0, null);
          });
        }
        return child;
      },
      killProcessGroup(id) {
        assert.equal(id, child.pid);
        setImmediate(() => close(null, "SIGKILL"));
      },
    };
    const digest = await runWatchdogLocked({
      config,
      root,
      runner,
      wait: async () => {
        assert.equal(open, false, "Retries require child settlement");
        trace.push("Retry");
      },
    });
    assert.equal(open, false);
    const successful = scenario === "ready" || scenario === "recovery";
    assert.equal(digest.verdict, successful ? "green" : "red");
    const observedRun = JSON.parse(
      await readFile(join(fixture, "watchdog", digest.runLog), "utf8"),
    );
    const expectedAttempts = { ready: 1, stall: 1, timeout: 3, recovery: 2 };
    assert.equal(observedRun.attempts, expectedAttempts[scenario]);
    trace.push("Published");
    const expected = ["Scheduled", "Running", "Settled"];
    for (let retry = 1; retry < expectedAttempts[scenario]; retry++) {
      expected.push("Retry", "Running", "Settled");
    }
    if (successful) expected.push("Verifying", "Settled");
    observe("watchdog", trace, [...expected, "Published"]);
  }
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
