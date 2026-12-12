import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, symlink, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, ready } from "../src/config.ts";
import { retained, supplied } from "../src/media/acquire.ts";
import { downloadUrlAllowed, type Capture } from "../src/media/provider.ts";
import { addSites } from "../src/pull.ts";
import { sha256 } from "../src/sync/files.ts";
import { localVideo } from "../src/media/library.ts";

test("a private library never silently re-creates a missing or swapped site", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "private-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const libraryRoot = join(root, "Library"),
    destination = join(libraryRoot, "Term", "AB1234");
  const file = join(root, "courses.json");
  const settings = {
    driveMountPath: root,
    libraryRoot,
    courses: [{ key: "AB1234", courseId: "one", destination }],
  };
  const write = async (obj: unknown) => writeFile(file, JSON.stringify(obj));
  await write(settings);
  await assert.rejects(loadConfig(root, file), /library/i);
  await mkdir(libraryRoot);
  const config = await loadConfig(root, file),
    site = config.courses[0]!;
  assert.equal(await ready(config, site), false);
  await mkdir(destination, { recursive: true });
  assert.equal(await ready(config, site), false);
  await writeFile(join(destination, ".ntulearn-site"), sha256("two") + "\n");
  assert.equal(await ready(config, site), false);
  await writeFile(join(destination, ".ntulearn-site"), sha256("one") + "\n");
  assert.equal(await ready(config, site), true);
  await write({ ...settings, volumeUUID: "00000000-0000-0000-0000-000000000000" });
  await assert.rejects(loadConfig(root, file), /volume/i);
  await write({
    ...settings,
    courses: [{ ...settings.courses[0], destination: join(root, "elsewhere") }],
  });
  await assert.rejects(loadConfig(root, file), /library/i);
  await symlink(destination, join(libraryRoot, "alias"));
  await write({
    ...settings,
    courses: [{ ...settings.courses[0], destination: join(libraryRoot, "alias") }],
  });
  await assert.rejects(loadConfig(root, file), /library/i);
});

test("full manual discovery adds only unseen site identities, disabled and unbound", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "intake-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const libraryRoot = join(root, "Library"),
    file = join(root, "private.json");
  await mkdir(libraryRoot);
  const json = { driveMountPath: root, libraryRoot, extra: "preserve", courses: [] };
  await writeFile(file, JSON.stringify(json));
  const before = await loadConfig(root, file);
  const discovery = [
    { id: "one", displayId: "AB1234" },
    { id: "two", displayId: "AB1234" },
  ];
  const first = await addSites(before, discovery);
  assert.equal(first.courses.length, 2);
  assert.equal(new Set(first.courses.map((c) => c.key)).size, 2);
  for (const site of first.courses) {
    assert.equal(site.enabled, false);
    assert.equal(site.module, undefined);
    assert(await ready(first, site));
  }
  const same = await addSites(first, [{ id: "one", displayId: "renamed" }]);
  assert.deepEqual(same.courses, first.courses);
  assert.equal(JSON.parse(await readFile(file, "utf8")).extra, "preserve");
  await assert.rejects(addSites(same, [{ id: "../wrong", displayId: "outside" }]));
  await writeFile(file, JSON.stringify({ ...json, extra: "changed" }));
  await assert.rejects(addSites(same, [{ id: "three" }]), /changed/);
  assert.equal(JSON.parse(await readFile(file, "utf8")).extra, "changed");
});

test("same-duration players on one page need a verified edition and player binding", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "retained-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const libraryRoot = join(root, "Library"),
    destination = join(libraryRoot, "one");
  const file = join(root, "courses.json");
  const id = "0_example1";
  const player: Capture = {
    id,
    title: "Tutorial",
    date: null,
    week: null,
    purpose: null,
    notes: "",
    played: true,
    duration: 60,
    streams: 1,
    assets: [],
    issues: [],
  };
  await mkdir(join(destination, "Recordings", id), { recursive: true });
  const name = join(destination, "Recordings", id, "Original.mp4");
  const choice = { entryId: "0_example2", notes: "Checked the other recording" };
  await writeFile(
    file,
    JSON.stringify({
      driveMountPath: root,
      libraryRoot,
      courses: [
        { key: "AB1234", courseId: "one", destination, recordings: { [sha256("music")]: choice } },
      ],
    }),
  );
  const site = (await loadConfig(root, file)).courses[0]!;
  assert.equal(await supplied(site, player), undefined);
  await writeFile(name, "music");
  await assert.rejects(supplied(site, player), /identity/);
  await writeFile(join(destination, "Practice.mp4"), "music");
  const local = [{ path: "Practice.mp4", title: "Practice", context: "" }];
  assert.equal(
    await retained(
      site,
      { url: "", id, title: "Practice", page: "Practice.md", sourceIdentity: sha256("page") },
      player,
      local,
      true,
    ),
    undefined,
  );
  assert(!downloadUrlAllowed(new URL("https://example.org/movie.mp4")));
  assert(!downloadUrlAllowed(new URL("http://ntulearnv1.ntu.edu.sg/movie.mp4")));
  assert(!downloadUrlAllowed(new URL("https://example.org@ntu-sg.zoom.us/redirect"), "Zoom"));
  assert(downloadUrlAllowed(new URL("https://ntulearnv1.ntu.edu.sg/attachment")));
  assert(downloadUrlAllowed(new URL("https://ntu-sg.zoom.us/recording"), "Zoom"));
});

test("repeated topic numbers retain the lecture number before a filename separator", () => {
  const title = (n: string) =>
    localVideo(
      "03 Video Lectures/01 Lecture " +
        n +
        "_ Subtitle/02 Video Lecture_ Topic 1 - Introduction.mp4",
    ).title;
  assert.equal(title("01"), "Lecture 01 · Topic 1 - Introduction");
  assert.equal(title("03"), "Lecture 03 · Topic 1 - Introduction");
});
