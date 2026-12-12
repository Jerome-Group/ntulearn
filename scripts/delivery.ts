import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { sha256 } from "../src/sync/files.ts";
import schema from "../repo-schema.json" with { type: "json" };

const repo = "Jerome-Group/ntulearn";
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const seconds = (ms: number) => Math.round(performance.now() - ms) / 1000;
function command(name: string, ...args: string[]) {
  return execFileSync(name, args, { encoding: "utf8", timeout: 45_000 }).trim();
}
const git = (...args: string[]) => command("git", "--no-replace-objects", ...args);

function coordinates(base: string, template?: string) {
  sha.parse(base);
  const head = sha.parse(git("rev-parse", "HEAD"));
  git("merge-base", "--is-ancestor", base, head);
  assert(!git("status", "--porcelain", "--untracked-files=all"), "Use a clean, committed checkout");
  if (template) assert.equal(git("cat-file", "-t", sha.parse(template)), "tree");
  return {
    schema_version: 1,
    head,
    base,
    tree: git("rev-parse", "HEAD^{tree}"),
    template_tree: template ?? null,
    guard_blob: git("rev-parse", base + ":bin/check-template"),
    scanner_blob: git("rev-parse", base + ":scripts/check-secrets.sh"),
  };
}
type Check = { name: string; command: string; args: string[]; input?: Buffer };
function checks(c: ReturnType<typeof coordinates>): Check[] {
  const fromBase = (blob: string) =>
    execFileSync("git", ["--no-replace-objects", "cat-file", "blob", sha.parse(blob)]);
  return [
    {
      name: "template",
      command: "python3",
      args: [
        "-IB",
        "-",
        "--base",
        c.base,
        "--head",
        c.head,
        ...(c.template_tree ? ["--template-tree", c.template_tree] : []),
      ],
      input: fromBase(c.guard_blob),
    },
    { name: "native", command: "npm", args: ["run", "check"] },
    { name: "publication", command: process.execPath, args: ["scripts/tlc.ts"] },
    {
      name: "credentials",
      command: "sh",
      args: ["-s", "--", c.base + ".." + c.head],
      input: fromBase(c.scanner_blob),
    },
  ];
}

export function checkNative(log: string, controls: string[]) {
  assert.match(log, /^# fail 0$/m);
  assert.match(log, /^# skipped 0$/m);
  assert.match(log, /^# todo 0$/m);
  const passed = log.split("\n").filter((line) => /^ok \d+ - /.test(line));
  for (const control of controls)
    assert(
      passed.some((line) => line.includes(control)),
      "Missing negative control: " + control,
    );
}

function checkedLog(file: string, name: string) {
  assert(lstatSync(file).isFile(), "Expected a regular check log");
  const bytes = readFileSync(file);
  if (name === "publication")
    for (const rule of schema.subsystems.custody.formal.counterexamples)
      assert(bytes.includes("CONTROL " + rule + "\n"), "Missing TLC counterexample: " + rule);
  if (name === "native")
    checkNative(
      bytes.toString("utf8"),
      Object.values(schema.subsystems).flatMap((area) => area.formal.controls),
    );
  return sha256(bytes);
}

export function verify(base: string, output: string, template?: string) {
  const start = performance.now();
  const c = coordinates(base, template);
  assert(
    isAbsolute(output) &&
      relative(process.cwd(), resolve(realpathSync(dirname(output)), basename(output))).startsWith(
        "../",
      ),
    "Choose a fresh absolute output directory outside the repository",
  );
  mkdirSync(output, { mode: 0o700 });
  const results = [];
  for (const check of checks(c)) {
    const began = performance.now();
    const file = join(output, check.name + ".log");
    const fd = openSync(file, "wx", 0o600);
    try {
      const result = spawnSync(check.command, check.args, {
        input: check.input,
        stdio: ["pipe", fd, fd],
        timeout: 360_000,
      });
      if (result.error) throw result.error;
      assert.equal(result.status, 0, "Inspect " + file);
      results.push({
        name: check.name,
        seconds: seconds(began),
        exit: result.status,
        sha256: checkedLog(file, check.name),
      });
    } finally {
      closeSync(fd);
    }
  }
  assert.deepEqual(coordinates(base, template), c, "Source changed during verification");
  const report = {
    ...c,
    passed: true,
    node: process.version,
    platform: process.platform,
    checks: results,
    verification_seconds: seconds(start),
  };
  writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
  console.log(JSON.stringify(report));
}

function admit(proof: string, template?: string) {
  assert(lstatSync(proof).isFile());
  const raw = readFileSync(proof);
  const {
    checks: rows,
    passed,
    node,
    platform,
    verification_seconds,
    ...given
  } = z
    .strictObject({
      schema_version: z.literal(1),
      base: sha,
      head: sha,
      tree: sha,
      guard_blob: sha,
      scanner_blob: sha,
      template_tree: sha.nullable(),
      passed: z.literal(true),
      node: z.string(),
      platform: z.string(),
      verification_seconds: z.number().nonnegative(),
      checks: z.array(
        z.strictObject({
          name: z.string(),
          seconds: z.number().nonnegative(),
          exit: z.literal(0),
          sha256: z.string(),
        }),
      ),
    })
    .parse(JSON.parse(raw.toString("utf8")));
  const c = coordinates(given.base, template);
  assert.deepEqual(given, c, "Proof is for a different revision, guard or template");
  const expected = checks(c);
  assert.deepEqual(
    rows.map((r) => r.name),
    expected.map((r) => r.name),
  );
  for (const row of rows)
    assert.equal(row.sha256, checkedLog(join(dirname(proof), row.name + ".log"), row.name));
  const guard = expected[0];
  assert(guard?.input);
  execFileSync(guard.command, guard.args, { input: guard.input });
  return { ...c, proof_sha256: sha256(raw), verification_seconds };
}

function api(path: string, filter: string): unknown {
  return JSON.parse(command("gh", "api", "repos/" + repo + path, "--jq", filter));
}
const required = ["checks", "code"];

export async function land(pr: string, proof: string, apply: boolean, template?: string) {
  assert.match(pr, /^[1-9][0-9]*$/);
  const source = admit(proof, template);
  const { base, head, tree } = source;
  const pull = "/pulls/" + pr;
  const branch = () => api("/branches/main", "[.protected,.commit.sha]");
  assert.deepEqual(api("", "[.full_name,.default_branch,.allow_squash_merge]"), [
    repo,
    "main",
    true,
  ]);
  const rules = "/rules/branches/main";
  assert.deepEqual(api(rules, "[.[].type]|unique|sort"), [
    "deletion",
    "non_fast_forward",
    "pull_request",
    "required_linear_history",
    "required_status_checks",
  ]);
  assert.deepEqual(
    api(
      rules,
      '[.[]|select(.type=="required_status_checks")|.parameters|[.strict_required_status_checks_policy,([.required_status_checks[].context]|sort)]]',
    ),
    [[true, required]],
  );
  assert.deepEqual(
    api(
      rules,
      '[.[]|select(.type=="pull_request")|.parameters|[.allowed_merge_methods,.required_review_thread_resolution]]',
    ),
    [[["squash"], true]],
  );
  function ready() {
    assert.deepEqual(branch(), [true, base]);
    assert.deepEqual(
      api(
        pull,
        "[.head.sha,.head.repo.full_name,.base.sha,.base.ref,.base.repo.full_name,.state,.draft,.merged,.auto_merge,.mergeable,.mergeable_state]",
      ),
      [head, repo, base, "main", repo, "open", false, false, null, true, "clean"],
      "PR must be mergeable at this protected base with no pending request",
    );
  }
  ready();
  const checks = z
    .array(z.object({ name: z.string(), state: z.literal("SUCCESS"), bucket: z.literal("pass") }))
    .parse(
      JSON.parse(
        command(
          "gh",
          "pr",
          "checks",
          pr,
          "--repo",
          repo,
          "--required",
          "--json",
          "name,bucket,state",
        ),
      ),
    );
  assert.deepEqual(checks.map((r) => r.name).sort(), required);
  assert.deepEqual(api("/git/commits/" + head, "[.tree.sha]"), [tree]);
  const decision = { ...source, pr, required, action: "squash" };
  if (!apply) return console.log(JSON.stringify(decision));
  ready();
  const start = performance.now();
  command("gh", "pr", "merge", pr, "--repo", repo, "--squash", "--match-head-commit", head);
  for (const delay of [0, 1000, 2000, 4000]) {
    await wait(delay);
    const merged = z
      .tuple([z.boolean(), sha.nullable(), sha, z.string()])
      .parse(api(pull, "[.merged,.merge_commit_sha,.head.sha,.state]"));
    const id = merged[1];
    if (!merged[0] || !id) continue;
    assert.deepEqual(merged, [true, id, head, "closed"]);
    assert.deepEqual(branch(), [true, id]);
    assert.deepEqual(api("/git/commits/" + id, "[.tree.sha,[.parents[].sha]]"), [tree, [base]]);
    return console.log(
      JSON.stringify({ ...decision, merged: id, merge_readback_seconds: seconds(start) }),
    );
  }
  throw new Error("Squash unconfirmed. Read the PR and protected branch before retrying.");
}
