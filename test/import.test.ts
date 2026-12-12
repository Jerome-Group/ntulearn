import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { loadConfig } from "../src/config.ts";
import { MANIFEST, STATUS } from "../src/evidence.ts";
import { importSite } from "../src/sync/import.ts";
import { demo, start } from "./support/demo.ts";
import { checkChart } from "./support/flow.ts";

const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

test("two sites retain originals and independent editions with one transfer per revision", (t) => {
  const { run, mirror, root, receipt, manifest, latest, requests } = demo(t);
  const transfers = () => requests().filter((path) => path.startsWith("/bbcswebdav/")).length;
  run("first");
  const first = manifest();
  const other = manifest(1);
  assert.equal(first.siteId, digest("one"));
  assert.equal(other.siteId, digest("two"));
  assert.deepEqual(
    latest().sites.map((s) => s.status),
    ["complete", "complete", "excluded"],
  );
  assert(!existsSync(join(root, "Modules/Y1S1/CD5678")));
  assert.equal(transfers(), 2);
  assert.equal(first.entries.length, 2);
  const attachment = first.entries.find((e) => e.kind === "attachment");
  assert(attachment);
  assert.equal(attachment.relativePath, "01 Week 1/01 Slides.pdf");
  assert.notEqual(attachment.sha256, other.entries.find((e) => e.kind === "attachment")?.sha256);
  for (const [i, m] of [first, other].entries()) {
    const r = receipt(i);
    assert.equal(r.attemptId, latest().attemptId);
    assert.equal(r.manifestSha256, digest(readFileSync(join(mirror(i), MANIFEST))));
    for (const e of m.entries) {
      assert.equal(e.sourceIdentity, first.entries.find((f) => f.kind === e.kind)?.sourceIdentity);
      assert.equal(e.relativePath, first.entries.find((f) => f.kind === e.kind)?.relativePath);
      const bytes = readFileSync(join(mirror(i), e.relativePath));
      assert.equal(e.sha256, digest(bytes));
      assert.equal(e.bytes, bytes.length);
    }
  }
  run("revised");
  const next = manifest();
  assert.notEqual(next.attemptId, first.attemptId);
  assert.equal(transfers(), 3);
  for (const before of first.entries) {
    const entry = next.entries.find((e) => e.sourceIdentity === before.sourceIdentity);
    assert(entry);
    assert.notEqual(entry.version, before.version);
    assert.notEqual(entry.relativePath, before.relativePath);
    assert.equal(digest(readFileSync(join(mirror(), before.relativePath))), before.sha256);
    const bytes = readFileSync(join(mirror(), entry.relativePath));
    assert.equal(digest(bytes), entry.sha256);
    assert.match(bytes.toString(), entry.kind === "attachment" ? /version 2/ : /room B/);
  }
  run("repeat");
  assert.equal(transfers(), 3);
  assert.deepEqual(manifest().entries, next.entries);
  assert.deepEqual(manifest(1).entries, other.entries);
  assert.deepEqual(receipt().counts, {
    downloaded: 0,
    skipped: 1,
    markdown: 1,
    failures: 0,
    uncopied: 0,
  });
  assert.match(run("repeat", 1, ["verify", "all"]), /"status":"missing"/);
  run("first", 0, ["sync", "CD5678"]);
  assert.equal(JSON.parse(run("repeat", 0, ["verify", "all"])).sites.length, 3);
});

test("refusal, unread feeds and zero successful sites cannot hide behind previous success", (t) => {
  const { run, latest, receipt, manifest, mirror } = demo(t);
  run("first");
  const first = manifest(1);
  const copied = receipt(1).status;
  const later = "2026-06-10T22:00:00.000Z";
  run("refused", 1, undefined, later);
  assert.equal(latest().status, "partial");
  assert.equal(receipt(1).status, "refused");
  const refused = receipt(1).status;
  assert.equal(receipt(1).lastSuccessfulAt, start);
  assert.equal(receipt(1).manifestSha256, null);
  assert.deepEqual(manifest(1), first);
  const saved = JSON.parse(readFileSync(join(mirror(1), "Last complete import.json"), "utf8"));
  assert.equal(saved.receipt.status, "complete");
  assert.deepEqual(JSON.parse(saved.manifest), first);
  assert.equal(digest(saved.manifest), saved.receipt.manifestSha256);
  run("all-refused", 1, undefined, later);
  assert.deepEqual(
    latest().sites.map((s) => s.status),
    ["refused", "refused", "excluded"],
  );
  assert.equal(latest().status, "failed");
  run("unread", 1, undefined, later);
  assert.equal(latest().status, "failed");
  assert.equal(receipt().status, "partial");
  assert.equal(receipt().verification, "passed");
  assert.deepEqual(receipt().unread, ["announcements"]);
  const partial = receipt(1).status;
  assert.deepEqual(
    manifest().entries.map((e) => e.kind),
    ["attachment"],
  );
  run("recovered", 0, undefined, later);
  assert.equal(latest().status, "complete");
  assert.equal(receipt(1).lastSuccessfulAt, later);
  checkChart("additive-publication", "import", [
    ["missing", "first", copied],
    [copied, "denied", refused],
    [refused, "unread", partial],
    [partial, "recovery", receipt(1).status],
  ]);
});

test("same-size damage invalidates the copy, preserves local edits and cannot renew success", (t) => {
  const { run, receipt, mirror, manifest, latest } = demo(t);
  run("first");
  const entry = manifest().entries.find((e) => e.kind === "attachment");
  assert(entry);
  const path = join(mirror(), entry.relativePath);
  const edit = Buffer.alloc(entry.bytes, 0x78);
  writeFileSync(path, edit);
  assert.match(run("first", 1, ["verify"]), /missing or changed/i);
  run("first", 1, undefined, "2026-06-11T21:01:00.000Z");
  assert.equal(latest().status, "partial");
  assert.equal(receipt().verification, "failed");
  assert.equal(receipt().lastSuccessfulAt, start);
  assert.equal(receipt().counts.failures, 1);
  assert.deepEqual(readFileSync(path), edit);
  assert(!manifest().entries.some((e) => e.sourceIdentity === entry.sourceIdentity));
});

test("rejects an altered manifest, wrong attempt and transplanted site binding", (t) => {
  const { run, mirror, receipt, manifest } = demo(t);
  run("first");
  const path = join(mirror(), MANIFEST);
  const status = join(mirror(), STATUS);
  const original = readFileSync(path);
  const before = receipt();
  const m = manifest();
  writeFileSync(path, Buffer.concat([original, Buffer.from(" ")]));
  assert.match(run("first", 1, ["status"]), /invalid/);
  m.attemptId = "d70935e4-d521-4430-ba41-4757bfe42135";
  const changed = JSON.stringify(m);
  writeFileSync(path, changed);
  writeFileSync(status, JSON.stringify({ ...before, manifestSha256: digest(changed) }));
  assert.match(run("first", 1, ["verify"]), /does not match/);
  const foreign = readFileSync(join(mirror(1), STATUS));
  writeFileSync(status, foreign);
  assert.match(run("first", 1), /Different site/);
  assert.deepEqual(readFileSync(status), foreign);
});

test("follows one recorded numbering change, rejects missing course binding and restores it on sync", (t) => {
  const { run, mirror, manifest, requests } = demo(t);
  run("first");
  const old = manifest().entries.find((e) => e.kind === "attachment");
  assert(old);
  const path = "02 Week 1/01 Slides.pdf";
  renameSync(join(mirror(), "01 Week 1"), join(mirror(), "02 Week 1"));
  rmSync(join(mirror(), "Course.md"));
  assert.match(run("first", 1, ["verify", "AB1234"]), /Course.md is missing/);
  run("first");
  assert.deepEqual(
    manifest().entries.find((e) => e.kind === "attachment"),
    { ...old, relativePath: path },
  );
  assert.equal(requests().filter((e) => e.startsWith("/bbcswebdav/")).length, 2);
  assert(!existsSync(join(mirror(), old.relativePath)));
  run("first", 0, ["verify", "AB1234"]);
});

test("rejects byte changes to the enclosing receipt or schedule during a read", (t) => {
  const { run } = demo(t);
  run("first");
  assert.match(run("torn-site", 1, ["verify", "AB1234"]), /Import changed/);
  assert.match(run("torn-schedule", 1, ["status"]), /Watchdog changed/);
  run("first", 0, ["verify", "AB1234"]);
  run("first", 0, ["status"]);
});

test("a corrected instructor figure and its page link follow the same revision", async (t) => {
  const { root, mirror, manifest } = demo(t);
  const config = await loadConfig(root, "courses.json");
  const site = config.courses[0]!;
  mkdirSync(mirror(), { recursive: true });
  const attachment = {
    fileName: "Diagram.png",
    resourceUrl: "https://ntulearn.ntu.edu.sg/courses/1/AB1234/db/_1_1/embedded/Diagram.png",
  };
  const link = {
    id: "notice",
    title: "Extra comments",
    position: 0,
    contentHandler: "resource/x-bb-courselink",
    contentDetailUrl: "/learn/api/v1/courses/one/contents/topic",
    contentDetail: {
      "resource/x-bb-courselink": {
        courseContent: "notice",
        linkSourceTable: "CONTENT",
        linkSourceId: "topic",
      },
    },
  };
  async function apply(text: string) {
    const result = await importSite(site, randomUUID(), {
      readCourse: async () => ({
        course: { id: "one", displayId: "AB1234", displayName: "Example" },
        items: [link],
        announcements: [],
        unavailable: { announcements: false, conversations: false },
      }),
      readAttachments: async () => [],
      readTopic: async () => ({
        body: "Refer to the diagram.",
        url: "https://ntulearn.ntu.edu.sg/ultra/courses/one/discussion/topic",
        files: [{ image: true, attachment }],
        incomplete: false,
      }),
      download: async () => Buffer.from(text),
    });
    assert.equal(result.status, "complete");
    const page = manifest().entries.find((e) => e.kind === "page")!;
    const copy = manifest().entries.find((e) => e.kind === "attachment")!;
    const document = join(mirror(), page.relativePath);
    const target = readFileSync(document, "utf8").match(/!\[Diagram.png\]\(<(.*?)>\)/)?.[1];
    assert(target);
    const path = resolve(dirname(document), decodeURIComponent(target));
    assert.equal(path, join(mirror(), copy.relativePath));
    assert.equal(readFileSync(path, "utf8"), text);
    return { document, path };
  }
  const first = await apply("original");
  const corrected = await apply("revision");
  assert.notEqual(first.document, corrected.document);
  assert.equal(readFileSync(first.path, "utf8"), "original");
  assert.deepEqual(await apply("revision"), corrected);
});
