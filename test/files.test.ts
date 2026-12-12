import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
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
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { checkChart } from "./support/flow.ts";
import {
  inside,
  inspectFile,
  publish,
  readBounded,
  sha256,
  writeAtomic,
} from "../src/sync/files.ts";

const conflict = { code: "SYNC_FILE_CONFLICT" };

test("publication outcomes agree with the one-writer projection", async (t) => {
  const path = join(await workspace(t), "example");
  const observed = async (body: string) => {
    try {
      return (await publish(path, body)) ? "Created" : "Identical";
    } catch (error) {
      assert(error instanceof Error && "code" in error && error.code === conflict.code);
      return "Conflict";
    }
  };
  const outputs = [await observed("A"), await observed("A"), await observed("B")];
  assert.deepEqual(outputs, ["Created", "Identical", "Conflict"]);
  checkChart(
    "additive-publication",
    "publication",
    outputs.map((value) => ["Request", "publish", value]),
  );
});

async function workspace(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ntulearn-files-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("validates relative paths through the last existing component", async (t) => {
  const root = await workspace(t);
  await mkdir(join(root, "data"));
  await writeFile(join(root, "file"), "");
  await symlink("data", join(root, "link"));
  await symlink("missing-target", join(root, "dangling"));

  assert.equal(await inside(root, "data/missing/leaf"), join(root, "data/missing/leaf"));
  assert.equal(await inside(root, "file"), join(root, "file"));
  for (const path of [
    "",
    ".",
    "..",
    "data/../file",
    "data//leaf",
    "/file",
    "data/",
    "data/./leaf",
    "data\\leaf",
    "file\0",
    "file/leaf",
    "link",
    "link/leaf",
    "dangling",
  ]) {
    await assert.rejects(inside(root, path), /relative path|non-directory ancestor/);
  }
});

test("hashes stable bytes and reads only within the requested bound", async (t) => {
  const root = await workspace(t);
  const path = join(root, "sample");
  assert.equal(await inspectFile(path), null);
  assert.equal(await readBounded(path, 0), null);
  await writeFile(path, "");
  assert.deepEqual(await readBounded(path, 0), Buffer.alloc(0));

  const body = Buffer.concat([Buffer.alloc(150_000, 0x42), Buffer.from([0, 1, 255])]);
  await writeFile(path, body);
  const hash = createHash("sha256").update(body).digest("hex");
  assert.equal(sha256(body), hash);
  assert.deepEqual(await inspectFile(path), { bytes: body.length, sha256: hash });
  assert.deepEqual(await readBounded(path, body.length), body);
  await assert.rejects(readBounded(path, body.length - 1), RangeError);
  await assert.rejects(readBounded(path, -1), RangeError);
});

test(
  "refuses directories, symlinks and pipes without following or replacing them",
  { timeout: 3000 },
  async (t) => {
    const root = await workspace(t);
    await mkdir(join(root, "directory"));
    await symlink("missing-target", join(root, "dangling"));
    await symlink("directory", join(root, "link"));
    execFileSync("mkfifo", [join(root, "pipe")]);

    for (const name of ["directory", "dangling", "link", "pipe"]) {
      const path = join(root, name);
      const before = await lstat(path);
      await assert.rejects(inspectFile(path), conflict);
      await assert.rejects(readBounded(path, 32), conflict);
      await assert.rejects(publish(path, "body"), conflict);
      await assert.rejects(writeAtomic(path, "body"), conflict);
      const after = await lstat(path);
      assert.equal(after.ino, before.ino);
      assert.equal(after.mode, before.mode);
    }

    assert.equal(await readlink(join(root, "dangling")), "missing-target");
    assert.deepEqual((await readdir(root)).sort(), ["dangling", "directory", "link", "pipe"]);
  },
);

test("concurrent publications preserve the winning inode and exact bytes", async (t) => {
  const root = await workspace(t);
  const path = join(root, "course.md");
  const requests = [
    "Writer A complete body\n",
    "Writer B complete body\n",
    "Writer A complete body\n",
  ];
  const results = await Promise.allSettled(requests.map((body) => publish(path, body)));
  assert.equal(
    results.filter((item) => item.status === "fulfilled" && item.value === true).length,
    1,
  );
  const winner = await readFile(path, "utf8");
  assert.ok(requests.includes(winner));

  for (const [index, result] of results.entries()) {
    if (requests[index] === winner) {
      assert.equal(result.status, "fulfilled");
    } else {
      assert.equal(result.status, "rejected");
      assert.equal(result.reason?.code, conflict.code);
    }
  }

  const before = await lstat(path, { bigint: true });
  assert.equal(await publish(path, Buffer.from(winner)), false);
  await assert.rejects(publish(path, winner.replace("\n", "!")), conflict);
  const after = await lstat(path, { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.equal(after.ctimeNs, before.ctimeNs);
  assert.equal(after.nlink, 1n);
  assert.deepEqual(await readdir(root), ["course.md"]);
});

test("atomic control writes replace regular files and leave missing parents intact", async (t) => {
  const root = await workspace(t);
  const path = join(root, "control.json");
  await writeAtomic(path, "old");
  const before = await lstat(path);
  await writeAtomic(path, Buffer.from("new"));
  const after = await lstat(path);
  assert.equal(await readFile(path, "utf8"), "new");
  assert.notEqual(after.ino, before.ino);

  const nested = join(root, "missing", "child");
  await assert.rejects(publish(nested, "new"), { code: "ENOENT" });
  await assert.rejects(writeAtomic(nested, "new"), { code: "ENOENT" });
  await assert.rejects(publish(join(path, "child"), "new"), { code: "ENOTDIR" });
  await assert.rejects(inspectFile(join(path, "child")), { code: "ENOTDIR" });
  assert.deepEqual(await readdir(root), ["control.json"]);
});
