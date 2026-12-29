import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Problem } from "../src/config.ts";
import { readScreens } from "../src/media/reader.ts";

test("reads an isolated visual turn and discards its scratch files", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "visual-reader-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const secretKey = "NTULEARN_READER_TEST_SECRET";
  const previous = process.env[secretKey];
  process.env[secretKey] = "synthetic";
  t.after(() => {
    if (previous === undefined) delete process.env[secretKey];
    else process.env[secretKey] = previous;
  });
  const executable = join(directory, "synthetic reader");
  const images = [join(directory, "screen 1.jpg"), join(directory, "screen 2.jpg")];
  for (const image of images) await writeFile(image, "synthetic image");
  const input = "Synthetic instructions.\nRead two screens.";
  const schema = { type: "object" };
  const value = { text: "Example" };
  const usage = { input_tokens: 17, cached_input_tokens: 0, output_tokens: 8 };
  const before = (await readdir(directory)).sort();

  const events = [
    { type: "thread.started", thread_id: "synthetic" },
    { type: "turn.started" },
    { type: "item.completed", item: { id: "one", type: "reasoning", text: "synthetic" } },
    {
      type: "item.completed",
      item: { id: "two", type: "agent_message", text: JSON.stringify(value) },
    },
    { type: "turn.completed", usage },
  ];
  async function fake(output: unknown[], exitCode = 0, exceedBuffer = false) {
    await writeFile(
      executable,
      `#!${process.execPath}
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
for (const option of ["--ignore-user-config", "--ephemeral", "--skip-git-repo-check", "--json"])
  assert(args.includes(option));
assert.equal(args[0], "exec");
assert.equal(args[args.indexOf("-s") + 1], "read-only");
assert.equal(args[args.indexOf("-m") + 1], "synthetic-model");
assert.equal(args.at(-1), "-");
const configs = args.flatMap((arg, i) => arg === "-c" ? [args[i + 1]] : []);
assert.deepEqual(configs.sort(), ${JSON.stringify([
        'approval_policy="never"',
        "features.apps=false",
        "features.hooks=false",
        "features.memories=false",
        "features.multi_agent=false",
        "features.plugins=false",
        "features.shell_tool=false",
        'model_reasoning_effort="low"',
        "project_doc_max_bytes=0",
        'web_search="disabled"',
      ])});
assert.deepEqual(args.flatMap((arg, i) => arg === "-i" ? [args[i + 1]] : []), ${JSON.stringify(images)});
assert.equal(fs.readFileSync(0, "utf8"), ${JSON.stringify(input)});
const root = process.cwd();
assert.equal(fs.realpathSync(path.dirname(root)), fs.realpathSync(${JSON.stringify(directory)}));
assert.equal(fs.statSync(root).mode & 0o777, 0o700);
for (const key of ["TMPDIR", "SQLITE_TMPDIR", "XDG_CACHE_HOME", "CODEX_HOME", "CODEX_SQLITE_HOME"])
  assert.equal(fs.realpathSync(process.env[key]), root);
assert.equal(process.env[${JSON.stringify(secretKey)}], undefined);
const schema = args[args.indexOf("--output-schema") + 1];
assert.equal(fs.realpathSync(path.dirname(schema)), root);
assert.equal(fs.statSync(schema).mode & 0o777, 0o600);
assert.deepEqual(JSON.parse(fs.readFileSync(schema, "utf8")), ${JSON.stringify(schema)});
assert.equal(fs.readlinkSync(path.join(root, "auth.json")), path.join(process.env.HOME, ".codex/auth.json"));
console.error("Private diagnostic");
if (${exceedBuffer}) console.log("x".repeat(4 * 1024 * 1024));
for (const row of ${JSON.stringify(output)}) console.log(JSON.stringify(row));
process.exitCode = ${exitCode};
`,
      { mode: 0o700 },
    );
  }
  const observed: unknown[] = [];
  const read = () =>
    readScreens(executable, directory, "synthetic-model", images, input, schema, "low", (u) =>
      observed.push(u),
    );
  const clean = async () =>
    assert.deepEqual((await readdir(directory)).sort(), [...before, "synthetic reader"].sort());

  await fake(events);
  const result = await read();
  assert.deepEqual(result.value, value);
  assert.deepEqual(result.usage, usage);
  assert(result.elapsedMs >= 0);
  await clean();

  for (const bad of [
    [
      ...events.slice(0, 2),
      { type: "item.started", item: { id: "tool", type: "command_execution" } },
      ...events.slice(2),
    ],
    [...events.slice(0, 2), { type: "error", message: "Private diagnostic" }, ...events.slice(2)],
    [
      ...events.slice(0, 2),
      { type: "turn.failed", error: { message: "Private diagnostic" } },
      ...events.slice(2),
    ],
    [...events.slice(0, 4), events[3], events[4]],
    events.slice(0, -1),
    [...events, events[2]],
    [...events.slice(0, -1), { type: "turn.completed", usage: { ...usage, output_tokens: -1 } }],
    [
      ...events.slice(0, 3),
      {
        type: "item.completed",
        item: { id: "two", type: "agent_message", text: "Private diagnostic" },
      },
      events[4],
    ],
  ]) {
    await fake(bad);
    await assert.rejects(
      read,
      (error) => error instanceof Problem && !error.message.includes("Private diagnostic"),
    );
    await clean();
  }
  const count = observed.length;
  await fake(events, 2);
  await assert.rejects(
    read,
    (error) => error instanceof Problem && !error.message.includes("Private diagnostic"),
  );
  await clean();
  assert.equal(observed.length, count + 1);
  assert.deepEqual(observed.at(-1), usage);
  await fake(events, 0, true);
  await assert.rejects(
    read,
    (error) => error instanceof Problem && /unavailable/.test(error.message),
  );
  await clean();
});
