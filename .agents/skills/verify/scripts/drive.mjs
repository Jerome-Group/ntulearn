#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const CASES = {
  doctor: [
    [["capabilities"], "missing-config", 0],
    [["check", "contracts"], "missing-config", 0],
  ],
  cli: [
    [["check", "contracts"], "check-evidence", 0],
    [["capabilities", "health"], "missing-config", 0],
    [["capabilities", "authentication"], "missing-config", 0],
    [["capabilities", "check:contracts"], "missing-config", 0],
    [["capabilities", "unknown-feature"], "missing-config", 2, "UNKNOWN_CAPABILITY"],
    [["capabilities", "media-worker"], "missing-config", 2, "UNKNOWN_CAPABILITY"],
    [["health", "unexpected"], "missing-config", 2, "USAGE"],
    [["check", "unknown"], "missing-config", 2, "CHECK_USAGE"],
    [["media-worker"], "missing-config", 1],
  ],
  local: [
    [["health"], "ready", 0, "SESSION_NOT_OPENED"],
    [["health"], "missing-config", 2, "CONFIG_UNAVAILABLE"],
    [["status"], "missing-config", 2, "CONFIG_UNAVAILABLE"],
    [["health"], "unsafe-profile", 1, "PROFILE_UNAVAILABLE_OR_UNSAFE"],
    [["health"], "profile-alias", 1, "PROFILE_UNAVAILABLE_OR_UNSAFE"],
    [["health"], "destination-alias", 0, "DESTINATIONS_PRESENT"],
    [["health"], "destination-escape", 2, "DESTINATIONS_UNREACHABLE"],
    [["health"], "config-null", 1, "CONFIG_UNAVAILABLE"],
    [["status"], "config-null", 1, "CONFIG_UNAVAILABLE"],
    [["health"], "config-array", 1, "CONFIG_UNAVAILABLE"],
    [["health"], "config-string", 1, "CONFIG_UNAVAILABLE"],
    [["status"], "ready", 0, "SYNC_RECEIPTS_COMPLETE"],
    [["status"], "missing-receipt", 2, "SYNC_RECEIPTS_INCOMPLETE"],
    [["status"], "old-receipt", 2, "SYNC_RECEIPTS_INCOMPLETE"],
    [["status"], "old-digest", 2, "DIGEST_STALE"],
    [["status"], "failed-receipt", 1, "SYNC_RECEIPTS_INCOMPLETE"],
    [["status"], "red-digest", 1, "DIGEST_RED"],
    [["status"], "invalid-receipt", 1, "SYNC_RECEIPTS_INCOMPLETE"],
    ...["alias", "fifo", "oversized"].flatMap((boundary) => [
      [["status"], `receipt-${boundary}`, 1, "SYNC_RECEIPTS_INCOMPLETE"],
      [
        ["status"],
        `digest-${boundary}`,
        1,
        boundary === "alias" ? "EVIDENCE_UNREADABLE" : "EVIDENCE_SIZE",
      ],
    ]),
  ],
  library: [
    [["library"], "library-ready", 0],
    [["library", "--course", "ab1234", "--query", "CONVERGENCE"], "library-ready", 0],
    [["library", "--query", "exam ü"], "library-ready", 0],
    [["library", "--query", "no matching phrase"], "library-ready", 0],
    [["library", "--query", "İ"], "library-unicode", 0],
    [["library", "--query", "ος"], "library-unicode", 0],
    [["library", "--query", "needle"], "library-dense", 0],
    [["library", "--html", "--query", "convergence"], "library-ready", 0],
    [["library"], "library-partial", 1],
    [["library"], "library-runtime", 2, "RUNTIME_OVERLAP"],
    [["library"], "missing-config", 2, "CONFIG_UNAVAILABLE"],
    [["library", "--unknown"], "missing-config", 2, "USAGE"],
  ],
  session: [
    [["login"], "missing-config", 1],
    [["discover"], "missing-config", 1],
  ],
  copy: ["sync", "verify", "renumber"].map((command) => [[command, "all"], "missing-config", 1]),
  watchdog: [
    [["watchdog"], "missing-config", 1],
    [["watchdog"], "watchdog-absent-mount", 1],
  ],
};
const PREREQUISITES = {
  session:
    "Owner invocation, private configuration, Chrome, NTU access, SSO/MFA, private 0700 profile.",
  copy: "Owner invocation, private configuration, authenticated Chrome, mounted Drive, distinct destinations; separate rename decision for renumber.",
  watchdog:
    "Owner invocation, private configuration, authenticated Chrome, mounted Drive, accessible destinations, available watchdog lock and retry time.",
};
const journey = process.argv[2];
assert(
  CASES[journey] && process.argv.length === 3,
  "Usage: drive.mjs <doctor|cli|local|library|session|copy|watchdog>",
);
await mkdir(join(ROOT, ".scratch"), { recursive: true });
const evidence = await mkdtemp(join(ROOT, ".scratch", "verify-"));
await chmod(evidence, 0o700);
const run = {
  journey,
  node: process.versions.node,
  startedAt: new Date().toISOString(),
  records: [],
};
let interrupted = false;
try {
  await doctor();
  if (journey !== "doctor") for (const entry of CASES[journey]) await drive(entry);
  if (PREREQUISITES[journey])
    run.fullJourney = {
      status: "verified-unreachable",
      attempted: CASES[journey].map(([args]) => args),
      prerequisites: PREREQUISITES[journey],
      proof:
        journey === "watchdog"
          ? "Missing-config refusal and absent-Drive red digest publication; lock, retries, and upstream work unrun."
          : "Missing-config boundary only; full upstream/mutation journey unrun.",
    };
  run.outcome = "passed";
} catch (error) {
  run.outcome = "failed";
  run.error = error.message;
  if (journey !== "doctor" && !interrupted && !run.unsettled) {
    try {
      await doctor();
    } catch (failure) {
      run.doctorAfterSurprise = failure.message;
    }
  }
}
run.finishedAt = new Date().toISOString();
await json(join(evidence, "run.json"), run);
console.log(
  JSON.stringify(
    {
      outcome: run.outcome,
      evidence,
      ...(run.fullJourney ? { fullJourney: run.fullJourney } : {}),
    },
    null,
    2,
  ),
);
process.exitCode = run.outcome === "passed" ? 0 : 1;

async function doctor() {
  for (const entry of CASES.doctor) await drive(entry);
}

async function observe(record, [args, kind, exit, code], root) {
  assert.equal(record.exitCode, exit);
  const [command] = args;
  if (command === "library") {
    observeLibrary(record, args, kind, code);
    return;
  }
  if (command === "media-worker") {
    assert.equal(record.stdout, "", "usage writes only stderr");
    assert(
      record.stderr.startsWith("Usage:") && !record.stderr.includes("media"),
      "expected usage",
    );
    return;
  }
  if (
    kind === "missing-config" &&
    ["login", "discover", "sync", "verify", "renumber", "watchdog"].includes(command)
  ) {
    assert.equal(record.stdout, "", "missing-config refusal writes only stderr");
    assert.equal(
      record.stderr,
      `No ${record.environment.NTULEARN_CONFIG_PATH}. Copy config/courses.example.json to it and edit it.\n`,
      "expected actionable refusal for the configured path",
    );
    return;
  }
  assert.equal(record.stderr, "", "structured response writes only stdout");
  assert(record.stdout, "expected JSON response");
  const value = JSON.parse(record.stdout);
  if (kind === "watchdog-absent-mount") {
    await observeWatchdog(value, record, root);
    return;
  }
  assert.equal(value.schemaVersion, 1);
  if (command === "capabilities" && exit === 0) {
    if (args[1])
      assert.deepEqual(
        value.commands.map((entry) => entry.id),
        [args[1] === "authentication" ? "login" : args[1]],
      );
    else {
      const manifest = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
      assert.deepEqual(
        value.commands.map((entry) => entry.script).sort(),
        Object.keys(manifest.scripts).sort(),
      );
      assert(!value.features.some((entry) => /media|transcript/.test(entry.id)));
      assert.equal(value.configuration.overrideEnvironmentVariable, "NTULEARN_CONFIG_PATH");
    }
  } else {
    assert.equal(value.command, command, "expected command result");
    assert.equal(value.exitCode, exit);
    assert.equal(value.status, ["passed", "failed", "blocked"][exit]);
    if (code)
      assert(
        value.checks.some((entry) => entry.code === code),
        code,
      );
    if (args[0] === "check" && exit === 0) {
      assert.equal(value.evidence.selection, "contracts");
      assert.deepEqual(
        value.checks.filter((entry) => entry.status === "passed").map(({ id }) => id),
        ["command-index", "feature-routes", "agent-instructions"],
        "repository contracts",
      );
      assert.deepEqual(
        value.checks
          .filter((entry) => entry.code === "NOT_SELECTED")
          .map(({ id, status }) => ({ id, status })),
        ["syntax", "format", "lint", "test"].map((id) => ({ id, status: "unrun" })),
      );
      if (kind === "check-evidence") {
        const directory = record.command.at(-1);
        const info = await lstat(directory);
        assert(info.isDirectory() && !info.isSymbolicLink());
        assert.equal(info.mode & 0o777, 0o700);
        const retained = value.evidence.privateEvidence;
        assert.equal(retained.complete, true);
        assert.deepEqual(
          retained.files.map(({ file }) => file),
          ["run.start.json", "run.result.json"],
        );
        for (const file of retained.files) {
          const path = join(directory, file.file),
            bytes = await readFile(path),
            stat = await lstat(path);
          assert(stat.isFile() && !stat.isSymbolicLink());
          assert.equal(stat.mode & 0o777, 0o600);
          assert.equal(bytes.length, file.bytes);
          assert.equal(createHash("sha256").update(bytes).digest("hex"), file.sha256);
        }
        const receipt = JSON.parse(await readFile(join(directory, "run.result.json"), "utf8"));
        assert.equal(receipt.evidenceStatus, "pending-final-settlement");
        assert.equal(receipt.checkResult.status, "passed");
        record.privateEvidence = { directory, ...retained };
      }
    }
    if (command === "status" && code === "CONFIG_UNAVAILABLE") {
      assert.deepEqual(
        value.checks.map(({ id }) => id),
        ["configuration"],
        "unavailable configuration reports no receipt counters",
      );
      assert.deepEqual(value.checks[0].evidence, {});
      assert.deepEqual(value.evidence, {});
    } else if (command === "status") {
      const receipts = value.checks.find((entry) => entry.id === "sync-receipts");
      const counter =
        {
          ready: "complete",
          "missing-receipt": "missing",
          "old-receipt": "stale",
          "old-digest": "complete",
          "failed-receipt": "failed",
          "red-digest": "complete",
          "invalid-receipt": "invalid",
        }[kind] ?? (kind.startsWith("receipt-") ? "invalid" : "complete");
      assert.equal(receipts.evidence[counter], 1, `observed ${counter} receipt`);
      assert.equal(
        receipts.status,
        ["failed-receipt", "invalid-receipt"].includes(kind) || kind.startsWith("receipt-")
          ? "failed"
          : ["missing-receipt", "old-receipt"].includes(kind)
            ? "blocked"
            : "passed",
      );
      assert.equal(value.evidence.artifactBytes, "unrun");
    }
    if (kind === "ready") assert.equal(value.evidence.upstreamCompleteness, "unrun");
    if (args[0] === "health" && kind === "ready")
      assert.equal(value.checks.find((entry) => entry.id === "session-validity").status, "unrun");
    assert(!value.checks.some((entry) => /media|runtime/.test(entry.id)));
  }
}

async function observeWatchdog(digest, record, root) {
  assert.equal(digest.verdict, "red");
  assert.equal(
    digest.message,
    "Drive not mounted — no run attempted; mount Google Drive, then run: npm run watchdog",
  );
  assert.equal(new Date(digest.timestamp).toISOString(), digest.timestamp);
  assert.match(digest.runLog, /^logs\/[A-Za-z0-9-]+\.json$/);

  const runLogPath = join("state", digest.runLog);
  const published = new Map([
    [join("state", "latest.json"), "file"],
    [join("state", "logs"), "directory"],
    [runLogPath, "file"],
  ]);
  record.after = await snapshot(root);
  assert.deepEqual(
    new Map(
      record.after.filter(({ path }) => published.has(path)).map(({ path, type }) => [path, type]),
    ),
    published,
    "only regular digest and run-log files were published",
  );
  assert.deepEqual(
    record.after.filter(({ path }) => !published.has(path)),
    record.before,
    "fixture modes and hashes unchanged outside watchdog publication",
  );

  const latest = JSON.parse(await readFile(join(root, "state", "latest.json"), "utf8"));
  assert.deepEqual(latest, digest, "latest.json matches stdout");
  const log = JSON.parse(await readFile(join(root, runLogPath), "utf8"));
  assert.equal(log.version, 1);
  assert.equal(log.startedAt, digest.timestamp);
  assert.equal(log.finishedAt, digest.timestamp);
  assert.deepEqual(log.verdict, { verdict: digest.verdict, message: digest.message });
  assert.equal(log.timeoutMs, 1_200_000, "default attempt budget in the refusal log");
  assert.equal(log.attempts, 0);
  assert.deepEqual(log.attemptResults, []);
  assert.equal(log.sync, null);
  assert.equal(log.verify, null);
  const driveMount = { path: join(root, "Drive"), present: false };
  assert.deepEqual(log.preChecks, {
    driveMount,
    destinations: [],
    history: [{ attempt: 0, ready: false, driveMount, destinations: [] }],
  });
  record.watchdogRunLog = log;
  record.assertions.push("red digest matches latest.json and the persisted zero-attempt run log");
}

function observeLibrary(record, args, kind, code) {
  assert.equal(record.stderr, "");
  if (args.includes("--html")) {
    assert(record.stdout.startsWith("<!doctype html>"));
    const payload = record.stdout.match(
      /<script id="catalogue" type="application\/json">([\s\S]*?)<\/script>/,
    );
    assert(payload, "HTML embeds a safe catalogue");
    const catalogue = JSON.parse(payload[1]);
    assert.equal(catalogue.materials.length, 3, "clearing the query retains all selected material");
    assert(catalogue.materials.some((entry) => entry.text.value?.includes("</script><img")));
    assert(!record.stdout.includes('</script><img src="https://example.invalid/injected">'));
    const policy = record.stdout
      .match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1]
      .replaceAll("&#39;", "'");
    const script = record.stdout.match(/<script>([\s\S]*?)<\/script>/)[1];
    const style = record.stdout.match(/<style>([\s\S]*?)<\/style>/)[1];
    for (const [type, content] of [
      ["script", script],
      ["style", style],
    ])
      assert(
        policy.includes(
          `${type}-src 'sha256-${createHash("sha256").update(content).digest("base64")}'`,
        ),
      );
    assert(policy.includes("connect-src 'none'"));
    assert(record.stdout.includes('id="readers"') && record.stdout.includes('id="queue"'));
    assert.equal(catalogue.limits.passagesPerDocument, 20);
    assert.equal(catalogue.limits.passagesPerSearch, 200);
    return;
  }
  const value = JSON.parse(record.stdout);
  assert.equal(value.schemaVersion, 1);
  assert.equal(value.command, "library");
  assert.equal(value.exitCode, record.exitCode);
  if (code) {
    assert(value.diagnostics.some((entry) => entry.code === code && entry.action));
    return;
  }
  if (["library-unicode", "library-dense"].includes(kind)) {
    assert.equal(value.materialCount, kind === "library-dense" ? 12 : 3);
    assert.equal(value.matchCount, kind === "library-dense" ? 12 : 1);
    assert(value.materials.every((material) => !("value" in material.text)));
    if (kind === "library-dense") {
      assert.equal(
        value.materials.reduce((sum, material) => sum + material.occurrences.total, 0),
        360,
      );
      assert.equal(
        value.materials.reduce((sum, material) => sum + material.passages.length, 0),
        200,
      );
      assert(value.materials.every((material) => material.passages.length <= 20));
      for (const material of value.materials)
        assert.deepEqual(material.occurrences, {
          total: 30,
          returned: material.passages.length,
          omitted: 30 - material.passages.length,
        });
      assert.deepEqual(value.materials.at(-1).occurrences, { total: 30, returned: 0, omitted: 30 });
    } else {
      const material = value.materials[0];
      const dotted = args.at(-1) === "İ";
      const start = dotted ? 2 : 6,
        end = dotted ? 3 : 8;
      assert.deepEqual(material.occurrences, { total: 1, returned: 1, omitted: 0 });
      assert.deepEqual(material.passages, [
        {
          start,
          end,
          line: dotted ? 1 : 2,
          column: dotted ? 2 : 1,
          context: { start: 0, end: 8, text: "😀İx\r\nΟΣ" },
        },
      ]);
    }
    return;
  }
  assert.equal(value.evidence.upstreamCompleteness, "unverified");
  assert.equal(value.evidence.currentSourceRevision, "unverified");
  assert.equal(
    value.materialCount,
    kind === "library-partial" ? 4 : args.includes("--course") ? 2 : 3,
  );
  assert.equal(
    value.matchCount,
    args.includes("CONVERGENCE") || args.includes("exam ü")
      ? 1
      : args.includes("no matching phrase")
        ? 0
        : value.materialCount,
  );
  assert.equal(value.courses[0].receipt.state, "partial");
  assert.equal(value.courses[0].receipt.stale, true);
  assert.deepEqual(value.courses[0].receipt.value.unread, ["announcements"]);
  assert.equal(value.courses[0].exclusions.symlink, 1);
  assert.equal(value.courses[0].exclusions.provenance, 1);
  assert.equal(value.courses[0].exclusions.hidden, 1);
  assert.equal(value.courses[0].exclusions.temporary, 1);
  assert(!record.stdout.includes("ATTACHMENT_BYTES_NOT_SEARCHABLE"));
  assert(!record.stdout.includes("PROVENANCE_NOT_SEARCHABLE"));
  if (args.includes("CONVERGENCE")) assert(value.materials[0].snippet.includes("convergence"));
  assert(value.materials.every((material) => !("value" in material.text)));
  if (args.includes("exam ü")) {
    assert(value.materials[0].url.endsWith("Exam%20%C3%BC%20%231.pdf"));
    assert.deepEqual(value.materials[0].occurrences, { total: 0, returned: 0, omitted: 0 });
  }
  if (kind === "library-partial") {
    assert.equal(value.status, "partial");
    assert(value.courses[0].diagnostics.some((entry) => entry.code === "TEXT_LIMIT"));
    assert(
      value.materials.some(
        (entry) => entry.name === "Oversized.md" && entry.text.state === "omitted",
      ),
    );
  }
}

async function fixture(root, kind) {
  const path = join(root, "courses.json");
  if (["missing-config", "check-evidence"].includes(kind)) return path;
  if (kind.startsWith("config-")) {
    await json(path, { "config-null": null, "config-array": [], "config-string": "invalid" }[kind]);
    return path;
  }
  if (kind.startsWith("library-")) return libraryFixture(root, kind, path);
  const profile = join(root, "profile"),
    driveMountPath = join(root, "Drive"),
    destination = join(driveMountPath, "course"),
    state = join(root, "state");
  if (kind !== "watchdog-absent-mount") {
    await mkdir(profile, { mode: 0o700 });
    await chmod(profile, kind === "unsafe-profile" ? 0o755 : 0o700);
    await mkdir(destination, { recursive: true });
  }
  await mkdir(state);
  let configuredDestination = destination;
  if (kind.startsWith("destination-")) {
    const target = kind === "destination-escape" ? join(root, "outside") : destination;
    await mkdir(target, { recursive: true });
    configuredDestination = join(driveMountPath, "alias");
    await symlink(target, configuredDestination);
  }
  if (kind === "profile-alias") await symlink(profile, join(root, "profile-alias"));
  await json(path, {
    profilePath: kind === "profile-alias" ? join(root, "profile-alias") : profile,
    statePath: join(state, "state.json"),
    driveMountPath,
    courses: [
      {
        key: "VERIFY_PRIVATE_FIXTURE",
        courseId: "_verification_fixture_1",
        destination: configuredDestination,
      },
    ],
  });
  if (kind === "watchdog-absent-mount") return path;
  await writeFile(join(destination, "owner-note.txt"), "Synthetic fixture.\n");
  const timestamp = new Date(
    Date.now() - (kind === "old-receipt" ? 72 * 3600000 : 1000),
  ).toISOString();
  if (kind !== "missing-receipt")
    await json(join(destination, "Sync status.json"), {
      schemaVersion: 1,
      producer: "ntulearn",
      status: kind === "failed-receipt" ? "failed" : "complete",
      startedAt: timestamp,
      finishedAt: timestamp,
      lastSuccessfulAt: kind === "failed-receipt" ? null : timestamp,
      counts: { downloaded: 0, skipped: 1, markdown: 0, uncopied: 0, failures: 0 },
      unread: [],
      ...(kind === "invalid-receipt" ? { unexpected: true } : {}),
    });
  await json(join(state, "latest.json"), {
    verdict: kind === "red-digest" ? "red" : "green",
    timestamp: new Date(Date.now() - (kind === "old-digest" ? 72 * 3600000 : 1000)).toISOString(),
    message: "VERIFY_PRIVATE_DIGEST_MESSAGE",
    runLog: "logs/VERIFY_PRIVATE_DIGEST_PATH.json",
    logTail: "VERIFY_PRIVATE_DIGEST_LOG",
  });
  if (/^(receipt|digest)-(alias|fifo|oversized)$/.test(kind)) {
    const receipt = kind.startsWith("receipt-");
    const evidencePath = receipt
      ? join(destination, "Sync status.json")
      : join(state, "latest.json");
    if (kind.endsWith("alias")) {
      const target = join(root, "evidence-target.json");
      await writeFile(target, await readFile(evidencePath));
      await rm(evidencePath);
      await symlink(target, evidencePath);
    } else if (kind.endsWith("fifo")) {
      await rm(evidencePath);
      await new Promise((resolve, reject) =>
        execFile("mkfifo", [evidencePath], { timeout: 2000 }, (error) =>
          error ? reject(error) : resolve(),
        ),
      );
    } else await writeFile(evidencePath, "x".repeat((receipt ? 16384 : 1048576) + 1));
  }
  return path;
}

async function libraryFixture(root, kind, path) {
  const destination = join(root, "AB1234");
  const second = join(root, "CD5678");
  const runtime = join(root, "private-runtime");
  await mkdir(destination);
  await mkdir(second);
  await mkdir(runtime, { mode: 0o700 });
  await json(path, {
    profilePath:
      kind === "library-runtime"
        ? join(destination, "nonhidden-profile")
        : join(runtime, "profile"),
    statePath: join(runtime, "state.json"),
    courses: [
      { key: "AB1234", courseId: "_verification_fixture_1", destination },
      { key: "CD5678", courseId: "_verification_fixture_2", destination: second },
    ],
  });
  await writeFile(
    join(destination, "Page.md"),
    '# Saved page\nUniform convergence is in the document body.\n</script><img src="https://example.invalid/injected">\n',
  );
  await writeFile(join(destination, "Exam ü #1.pdf"), "ATTACHMENT_BYTES_NOT_SEARCHABLE");
  await writeFile(join(second, "Announcement.md"), "# Announcement\nThe lecture moved.");
  if (kind === "library-unicode") await writeFile(join(destination, "Page.md"), "😀İx\r\nΟΣ");
  if (kind === "library-dense") {
    await rm(join(destination, "Page.md"));
    await rm(join(destination, "Exam ü #1.pdf"));
    await rm(join(second, "Announcement.md"));
    for (let index = 0; index < 12; index += 1)
      await writeFile(
        join(destination, `${String(index).padStart(2, "0")}.md`),
        "needle ".repeat(30),
      );
  }
  await mkdir(join(destination, "Source editions"));
  await writeFile(
    join(destination, "Source editions", "provenance.md"),
    "PROVENANCE_NOT_SEARCHABLE",
  );
  await mkdir(join(destination, ".hidden"));
  await writeFile(join(destination, ".hidden", "private.md"), "HIDDEN_NOT_SEARCHABLE");
  await writeFile(join(destination, "Pending.md.part-123"), "TEMPORARY_NOT_SEARCHABLE");
  await symlink(second, join(destination, "Nested alias"));
  const timestamp = new Date(Date.now() - 72 * 3600000).toISOString();
  await json(join(destination, "Sync status.json"), {
    schemaVersion: 1,
    producer: "ntulearn",
    status: "partial",
    startedAt: timestamp,
    finishedAt: timestamp,
    lastSuccessfulAt: null,
    counts: { downloaded: 0, skipped: 0, markdown: 1, uncopied: 0, failures: 1 },
    unread: ["announcements"],
  });
  if (kind === "library-partial")
    await writeFile(join(destination, "Oversized.md"), "x".repeat(256 * 1024 + 1));
  return path;
}

async function drive(entry) {
  assert(!interrupted && !run.unsettled, "previous child must settle before another drive");
  const [requested, kind] = entry;
  const args =
    kind === "check-evidence"
      ? [
          ...requested,
          "--evidence",
          join(ROOT, ".scratch", `check-evidence-${basename(evidence)}-${run.records.length}`),
        ]
      : requested;
  const root = await mkdtemp(join(tmpdir(), "ntulearn-verify-"));
  const path = join(
    evidence,
    `${String(run.records.length + 1).padStart(2, "0")}-${requested.join("-")}-${kind}.json`,
  );
  const record = {
    command: [process.execPath, join(ROOT, "src", "cli.mjs"), ...args],
    assertions: [],
  };
  try {
    const configPath = await fixture(root, kind);
    record.environment = { NTULEARN_CONFIG_PATH: configPath };
    record.before = await snapshot(root);
    Object.assign(record, await execute(args, configPath));
    run.unsettled = !record.settled;
    assert(
      record.settled && !record.killed && !record.signal && !interrupted,
      "child settled without timeout or signal",
    );
    record.assertions.push("child settled without timeout or signal");
    assert(
      !/VERIFY_PRIVATE_FIXTURE|_verification_fixture_[12]|VERIFY_PRIVATE_DIGEST_/.test(
        record.stdout,
      ),
      "stdout excludes upstream identifiers and private digest fields",
    );
    if (args[0] !== "library")
      assert(!record.stdout.includes(root), "operational output excludes private paths");
    record.assertions.push(
      args[0] === "library"
        ? "private local output excludes upstream identifiers"
        : "stdout excludes private fixture identifiers, paths, and digest fields",
    );
    await observe(record, entry, root);
    record.assertions.push("expected command response, exit and observations");
  } catch (error) {
    record.error = error.message;
  } finally {
    try {
      if (!run.unsettled) {
        record.after ??= await snapshot(root);
        if (kind !== "watchdog-absent-mount") {
          assert.deepEqual(record.after, record.before, "fixture modes and hashes unchanged");
          record.assertions.push("fixture modes and hashes unchanged");
        }
      }
    } finally {
      if (!run.unsettled) await rm(root, { recursive: true, force: true });
      record.cleanup = {
        fixture: root,
        removed: await lstat(root).then(
          () => false,
          (error) => error.code === "ENOENT",
        ),
      };
      if (!record.cleanup.removed) record.error = "owned fixture removal unconfirmed";
      await json(path, record);
      assert((await lstat(path)).size > 0, "evidence survives cleanup");
      run.records.push(path);
    }
  }
  assert(!record.error, `${args.join(" ")} ${kind}: ${record.error}`);
}

function execute(args, configPath) {
  return new Promise((done) => {
    const child = execFile(
      process.execPath,
      [join(ROOT, "src", "cli.mjs"), ...args],
      {
        cwd: ROOT,
        env: { ...process.env, NTULEARN_CONFIG_PATH: configPath },
        timeout: 15000,
        killSignal: "SIGKILL",
        maxBuffer: 2 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        done({
          stdout,
          stderr,
          exitCode: typeof error?.code === "number" ? error.code : error ? 1 : 0,
          signal: error?.signal ?? null,
          killed: error?.killed ?? false,
          settled: !child.pid || child.exitCode !== null || child.signalCode !== null,
          pid: child.pid,
          timeoutMs: 15000,
        });
      },
    );
    const stop = () => {
      interrupted = true;
      child.kill("SIGKILL");
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    child.once("close", () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    });
  });
}

async function snapshot(root) {
  const entries = [];
  async function visit(directory, prefix = "") {
    for (const name of (await readdir(directory)).sort()) {
      const path = join(directory, name),
        relative = join(prefix, name),
        info = await lstat(path);
      entries.push({
        path: relative,
        mode: (info.mode & 0o777).toString(8),
        type: info.isDirectory()
          ? "directory"
          : info.isFile()
            ? "file"
            : info.isSymbolicLink()
              ? "symlink"
              : info.isFIFO()
                ? "fifo"
                : "other",
        ...(info.isSymbolicLink() ? { target: await readlink(path) } : {}),
        ...(info.isFile()
          ? {
              sha256: createHash("sha256")
                .update(await readFile(path))
                .digest("hex"),
            }
          : {}),
      });
      if (info.isDirectory()) await visit(path, relative);
    }
  }
  await visit(root);
  return entries;
}

async function json(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}
