import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { emptyCounts, relativePath, STATUS } from "../src/evidence.ts";
import { sha256 } from "../src/sync/files.ts";
import { HISTORY, history, remember } from "../src/sync/history.ts";
import { plan, prepare } from "../src/sync/editions.ts";
import { importSite, type Client } from "../src/sync/import.ts";
import { verify } from "../src/verify.ts";
import { demo, start } from "./support/demo.ts";

const slides = {
  kind: "attachment" as const,
  path: "01 Notes.pdf",
  itemId: "lecture",
  modifiedDate: "2026-06-10T12:00:00Z",
  attachment: { id: "one", resourceUrl: "/bbcswebdav/one" },
};

test("new MP4 copies receive a suffix without changing ambiguous or recorded paths", async (t) => {
  const { mirror } = demo(t);
  const root = mirror();
  const video = { ...slides, path: "01 Clip" };
  const bytes = Buffer.from(
    "000000206674797069736f6d0000020069736f6d69736f32617663316d703431",
    "hex",
  );
  const legacy = { ...video, path: "02 Legacy Clip" };
  const fixedName = { ...video, path: "03 Explicit.m4v" };
  const ambiguous = { ...video, path: "04 Unidentified" };
  const generic = Buffer.from("000000146674797069736f6d0000020069736f6d", "hex");
  const legacyHash = sha256("legacy clip");
  const hash = sha256(bytes);
  await writeFile(join(root, legacy.path), bytes);
  const old = {
    kind: "attachment" as const,
    sourceIdentity: legacyHash,
    version: hash,
    sha256: hash,
    bytes: bytes.length,
    relativePath: legacy.path,
  };
  await remember(root, old, legacy.path, sha256("initial fingerprint"));
  const retained = await prepare(root, legacy, legacyHash, false, async () => bytes);
  assert.equal(retained.created, false);
  assert.deepEqual(retained.entry, old);
  assert.deepEqual(await readFile(join(root, old.relativePath)), bytes);
  for (const [source, body, expected] of [
    [video, bytes, video.path + ".mp4"],
    [fixedName, bytes, fixedName.path],
    [ambiguous, generic, ambiguous.path],
  ] as const) {
    const item = await prepare(root, source, sha256(source.path), false, async () => body);
    assert.equal(item.entry.relativePath, expected);
    assert.deepEqual(await readFile(join(root, expected)), body);
  }
});

test("identity is independent of filename and bytes, unstable references require fresh evidence", async (t) => {
  const { mirror } = demo(t);
  const root = mirror();
  const [a, b] = plan([slides, { ...slides, itemId: "other" }]);
  assert(a?.id && b?.id && a.collides && b.collides && a.id !== b.id);
  const bytes = Buffer.from("identical");
  const download = async () => bytes;
  const paths = new Set<string>();
  for (const row of [a, b]) {
    assert(row.id);
    const { entry, record } = await prepare(root, row.file, row.id, row.collides, download);
    assert(record);
    paths.add(entry.relativePath);
    await remember(root, entry, record.originalPath, record.fingerprint);
    const later = await prepare(
      root,
      { ...slides, path: "09 Moved.pdf" },
      row.id,
      false,
      async () => assert.fail("redundant transfer"),
    );
    assert.deepEqual(later.entry, entry);
  }
  assert.equal(paths.size, 2);
  assert(plan([slides, slides]).every((row) => row.id === null));
  const signed = "/bbcswebdav/signed?token=fixture-secret";
  assert.equal(plan([{ ...slides, attachment: { resourceUrl: signed } }])[0]?.id, null);
  let fetched = 0;
  for (const file of [
    { ...slides, modifiedDate: null },
    { ...slides, attachment: { ...slides.attachment, resourceUrl: signed } },
  ]) {
    for (let i = 0; i < 2; i++) {
      const { entry, record } = await prepare(root, file, a.id, false, async () => {
        fetched++;
        return bytes;
      });
      if (record) await remember(root, entry, record.originalPath, record.fingerprint);
    }
  }
  assert.equal(fetched, 4);
  assert.doesNotMatch(JSON.stringify(await history(root, a.id)), /fixture-secret/);
});

test("no provenance never overwrites the occupant or resolves ambiguous numbered copies", async (t) => {
  const { mirror } = demo(t);
  const root = mirror();
  const id = sha256("one");
  const local = join(root, "02 Notes.pdf");
  await writeFile(local, "authored");
  const item = await prepare(root, slides, id, false, async () => Buffer.from("upstream"));
  assert.notEqual(item.entry.relativePath, slides.path);
  assert.equal(await readFile(local, "utf8"), "authored");
  await writeFile(join(root, "03 Notes.pdf"), "other");
  assert.deepEqual(await history(root, id), []);
  const resumed = await prepare(root, slides, id, false, async () =>
    assert.fail("redownload of retained bytes"),
  );
  assert.deepEqual(resumed.entry, item.entry);
  assert.equal(await readFile(local, "utf8"), "authored");
  await assert.rejects(
    prepare(root, slides, sha256("unrecorded source"), false, async () => Buffer.from("upstream")),
    /Ambiguous/,
  );
  for (const path of [
    "../notes",
    "a/../notes",
    "Source editions/file",
    "Sync status.json",
    ".ntulearn.part-" + randomUUID(),
  ])
    assert(!relativePath.safeParse(path).success);
  await symlink(mirror(1), join(root, "link"));
  await assert.rejects(
    prepare(root, { ...slides, path: "link/notes" }, id, false, async () =>
      Buffer.from("upstream"),
    ),
    /symlink/,
  );
});

test("legacy audit verifies distinct paths, never promotes ambiguous identities or accepts changed history", async (t) => {
  const { root, mirror } = demo(t);
  const config = await loadConfig(root, "courses.json");
  const directory = mirror();
  const path = "Notes.md",
    bytes = "archived";
  await writeFile(
    join(directory, "Course.md"),
    "- Source: https://ntulearn.ntu.edu.sg/ultra/courses/one/outline\n",
  );
  await writeFile(
    join(directory, STATUS),
    JSON.stringify({
      schemaVersion: 1,
      producer: "ntulearn",
      status: "complete",
      startedAt: start,
      finishedAt: start,
      lastSuccessfulAt: start,
      counts: emptyCounts(),
      unread: [],
    }),
  );
  await writeFile(join(directory, path), bytes);
  for (const id of ["first", "second"]) {
    await remember(
      directory,
      {
        kind: "page",
        relativePath: path,
        sourceIdentity: sha256(id),
        version: sha256(bytes),
        bytes: bytes.length,
        sha256: sha256(bytes),
      },
      path,
    );
  }
  const audit = () => verify(config, "AB1234");
  assert.deepEqual((await audit()).sites, [
    { key: "AB1234", status: "legacy", coverage: "unknown", verified: 1, ambiguous: 1 },
  ]);
  const folder = join(directory, HISTORY, sha256("first"));
  await writeFile(join(folder, ".ntulearn.part-" + randomUUID()), "transient");
  assert.equal((await audit()).sites[0]?.status, "legacy");
  await writeFile(join(folder, sha256("other") + ".json"), "{}");
  assert.equal((await audit()).sites[0]?.status, "invalid");
});

test("verifies the published bytes after the final transfer, preserves useful partial material", async (t) => {
  const { root, mirror, receipt, manifest } = demo(t);
  const site = (await loadConfig(root, "courses.json")).courses[0];
  assert(site);
  const client: Client = {
    async readCourse() {
      return {
        course: { id: "one", displayName: "AB1234" },
        announcements: [],
        items: [
          { id: "a", title: "First" },
          { id: "b", title: "Second" },
          { id: "empty", title: "Unavailable" },
        ],
        unavailable: { announcements: false, conversations: false },
      };
    },
    async readAttachments(_course, item) {
      return item.id === "empty"
        ? []
        : [{ id: item.id, fileName: item.id + ".txt", resourceUrl: "/bbcswebdav/" + item.id }];
    },
    async download(file) {
      if (file.id === "b") await writeFile(join(mirror(), "01 a.txt"), "edit");
      return Buffer.from("kept");
    },
  };
  const partial = await importSite(site, randomUUID(), client);
  assert.deepEqual(partial.uncopiedPaths, ["01 Unavailable.md"]);
  assert.equal(receipt().status, "partial");
  assert.equal(receipt().verification, "failed");
  assert.equal(receipt().counts.uncopied, 1);
  assert.deepEqual(
    manifest().entries.map((e) => e.relativePath),
    ["01 b.txt"],
  );
  assert.equal(await readFile(join(mirror(), "01 a.txt"), "utf8"), "edit");
  const empty = await importSite(site, randomUUID(), {
    ...client,
    readCourse: async (id) => ({ ...(await client.readCourse(id)), items: [] }),
  });
  assert.equal(empty.status, "partial");
  assert.match(empty.issues.join(" "), /No source/);
});

test("restores missing legacy Markdown only when its exact recorded edition can be reproduced", async (t) => {
  const root = demo(t).mirror();
  const content = "# Old revision\n";
  const formatted =
    content +
    "\n---\n\nSource edition. [Retained original placement](<01%20Notes.md>); its ownership may be unproven, and its bytes and annotations are retained.\n";
  const file = { kind: "page" as const, path: "01 Notes.md", id: "page", content };
  const prior = {
    kind: file.kind,
    sourceIdentity: sha256("page"),
    version: sha256(content),
    sha256: sha256(formatted),
    bytes: formatted.length,
    relativePath: "01 Notes [source previous].md",
  };
  await remember(root, prior, file.path);
  const restored = await prepare(root, file, prior.sourceIdentity, false, async () =>
    assert.fail("page transfer"),
  );
  assert.deepEqual(restored.entry, prior);
  assert.equal(await readFile(join(root, prior.relativePath), "utf8"), formatted);
});
