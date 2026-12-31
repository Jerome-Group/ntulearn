import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { loadConfig } from "../src/config.ts";
import { readReport } from "../src/media/library.ts";
import { verifyReviews } from "../src/media/index.ts";
import { slot } from "../src/jobs.ts";
import { meteredReader, mediaUsage } from "../src/media/budget.ts";
import { locked } from "../src/run.ts";
import { registrations } from "../src/notes/sources.ts";
import { checkedReading } from "../src/notes/compare.ts";
import { supported } from "../src/notes/alignment.ts";
import { sha256 } from "../src/sync/files.ts";
import { checkChart } from "./support/flow.ts";
import { mediaFixture } from "./support/board.ts";

const text = "The triangle has base four and height free. Multiply and divide by two.";
const lecture =
  "Area of a right triangle. The triangle has base four and height three. Multiply the base by the height and divide by two.";
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "registration "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const libraryRoot = join(root, "collection"),
    modulesRoot = join(root, "Modules"),
    site = join(libraryRoot, "one"),
    directory = join(root, "run"),
    file = join(root, "courses.json"),
    feed = join(root, "Registered/lectures.json"),
    out = join(directory, "note-checks/latest.json");
  const siteId = sha256("one"),
    target = "Y2S2/AB1234",
    videoSha256 = sha256("film"),
    markdownSha256 = sha256("# Triangle\n\n" + text + "\n"),
    textSha256 = sha256(text + "\n");
  const folder = join(site, "Recordings", videoSha256),
    markdownPath = join(folder, "Lesson.md"),
    textPath = join(folder, textSha256 + ".txt");
  const tool = (name: string, code: string) =>
    writeFileSync(
      join(root, name),
      "#!" + process.execPath + "\nconst fs=require('node:fs');\n" + code + "\n",
      { mode: 0o700 },
    );
  mkdirSync(folder, { recursive: true });
  mkdirSync(directory);
  mkdirSync(dirname(feed));
  writeFileSync(join(site, ".ntulearn-site"), siteId + "\n");
  mkdirSync(join(root, "profile"), { mode: 0o700 });
  const reader = join(root, "read"),
    calls = join(root, "calls");
  const cfg = {
    libraryRoot,
    driveMountPath: root,
    profilePath: join(root, "profile"),
    statePath: join(directory, "state.json"),
    courses: [{ courseId: "one", key: "AB1234", module: target, enabled: true, destination: site }],
    visualReader: { executable: reader, model: "synthetic", reviewEffort: "medium" },
    lectureSources: { feed, modulesRoot, siteIds: [siteId] },
  };
  const save = () => writeFileSync(file, JSON.stringify(cfg));
  save();
  mediaFixture(root);
  const pdf = (name: string, body: string, relatedEdition: string | null = null) => {
    const path = "10 Learning Materials/10 Lecture Materials/" + name + ".pdf";
    const disk = join(modulesRoot, target, path);
    mkdirSync(dirname(disk), { recursive: true });
    writeFileSync(disk, "%PDF-1.7\n" + body);
    return {
      siteId,
      target,
      path,
      sha256: sha256(readFileSync(disk)),
      edition: sha256(name),
      role: relatedEdition ? "annotation" : "lecture",
      week: 8 as number | null,
      topic: "Area",
      relatedEdition,
    };
  };
  const a = pdf("original", lecture),
    b = pdf("annotated", "SCANNED", a.edition);
  const send = (...sources: unknown[]) =>
    writeFileSync(
      feed,
      JSON.stringify({
        schemaVersion: 1,
        producer: "academic-os",
        kind: "lecture-sources",
        sources,
      }) + "\n",
    );
  tool(
    "pdftotext",
    `const source=process.argv.find(a=>a.endsWith('.pdf'));
const data=fs.readFileSync(source,'utf8').split('\\n')[1];process.stdout.write((data==="SCANNED"?"":data)+'\\f');`,
  );
  tool("pdftoppm", `process.stdout.write(Buffer.from([255,216,255,224,255,217]));`);
  tool(
    "tesseract",
    "process.stdout.write(" +
      JSON.stringify(lecture + " Perpendicular height is marked in red.") +
      ");",
  );
  function readerOutput(heard = "height free", extra = "") {
    const checks = heard
      ? [
          {
            page: 1,
            heard,
            reading: "Use the perpendicular height $3$.",
            evidence: "The diagram labels the height three.",
            screen: "The triangle has a vertical leg.",
          },
        ]
      : [];
    const events = [
      { type: "thread.started" },
      { type: "turn.started" },
      { type: "item.completed", item: { type: "agent_message", text: JSON.stringify({ checks }) } },
      { type: "turn.completed", usage: { input_tokens: 300, output_tokens: 40 } },
    ];
    tool(
      "read",
      `const input=fs.readFileSync(0,'utf8');if(!input.includes('height free')||process.argv.filter(a=>a==='-i').length<2)process.exit(3);fs.appendFileSync(${JSON.stringify(calls)},'call\\n');${extra}
for(const e of ${JSON.stringify(events)})console.log(JSON.stringify(e));`,
    );
  }
  readerOutput();
  function lesson(week = 8, purpose = "Lecture") {
    writeFileSync(markdownPath, "# Triangle\n\n" + text + "\n");
    writeFileSync(textPath, text + "\n");
    const timed = "[00:00:00] " + text + "\n",
      timedTextSha256 = sha256(timed);
    writeFileSync(join(folder, timedTextSha256 + ".txt"), timed);
    writeFileSync(
      join(folder, "Lesson.json"),
      JSON.stringify({ videoSha256, markdownSha256, textSha256, timedTextSha256, images: [] }),
    );
    const videoPath = join(site, "original.mp4");
    writeFileSync(videoPath, "film");
    const recording = {
      videoSha256,
      markdownPath,
      markdownSha256,
      textSha256,
      textPath,
      videoPath,
      assets: [],
      title: "Area",
      id: "one",
      date: "2026-10-06",
      purpose,
      week,
      notes: "",
    };
    writeFileSync(
      join(site, "recordings.json"),
      JSON.stringify({ siteId, status: "complete", recordings: [recording], errors: [] }),
    );
  }
  const run = (command = "review-notes", code = 0, clock = "2026-12-29T00:00:00.000Z") => {
    const cli = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
    const campus = new URL("support/campus.ts", import.meta.url).href;
    const ret = spawnSync(process.execPath, ["--import", campus, cli, command], {
      env: {
        ...process.env,
        PATH: root + ":" + process.env.PATH,
        NTULEARN_CONFIG_PATH: file,
        NTULEARN_SCENARIO: "interrupted",
        NTULEARN_CLOCK: clock,
      },
      encoding: "utf8",
      timeout: 30000,
    });
    assert.equal(ret.status, code, ret.stdout + ret.stderr);
    return JSON.parse(ret.stdout || ret.stderr);
  };
  const count = () =>
    existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").length : 0;
  return {
    root,
    file,
    site,
    directory,
    modulesRoot,
    feed,
    out,
    cfg,
    save,
    a,
    b,
    pdf,
    send,
    readerOutput,
    lesson,
    run,
    count,
    markdownPath,
    textPath,
  };
}

test("registration before or after a lecture keeps both editions and never rewrites speech", (t) => {
  const f = fixture(t);
  const trace: [string, string, string][] = [];
  const waiting = f.run();
  assert.equal(waiting.status, "waiting");
  f.send(f.a);
  const first = f.run();
  assert.equal(first.status, "waiting");
  trace.push([waiting.status, "register PDF before class", first.status]);
  assert.equal(f.count(), 0);
  f.lesson();
  const before = [f.markdownPath, f.textPath].map((path) => readFileSync(path));
  const original = f.run();
  assert.equal(original.status, "complete");
  trace.push([first.status, "frozen lecture arrives", original.status]);
  const row = read(f.out).checks[0];
  assert.equal(row.sourceEdition, f.a.edition);
  assert.deepEqual(row.pages, [1]);
  const review = join(f.site, row.reviewPath);
  assert.equal(sha256(readFileSync(review)), row.reviewSha256);
  assert.match(readFileSync(review, "utf8"), /height free/);
  assert.equal(f.count(), 1);
  f.send(f.a, f.b);
  const late = f.run();
  assert.equal(late.status, "complete");
  trace.push([original.status, "register annotated edition", late.status]);
  assert.equal(f.count(), 2);
  const index = read(f.out);
  assert.equal(index.sourcesSha256, sha256(readFileSync(f.feed)));
  assert.deepEqual(
    new Set(index.checks.map((c: { sourceEdition: string }) => c.sourceEdition)),
    new Set([f.a.edition, f.b.edition]),
  );
  assert.equal(sha256(readFileSync(review)), row.reviewSha256);
  const repeat = f.run();
  assert.equal(repeat.status, "complete");
  assert.equal(f.count(), 2);
  trace.push([late.status, "replay", repeat.status]);
  assert.deepEqual(read(f.out), index);
  assert.deepEqual(
    [f.markdownPath, f.textPath].map((path) => readFileSync(path)),
    before,
  );
  assert(!existsSync(join(f.root, "requests.txt")));
  assert(!existsSync(join(f.directory, "latest.json")));
  assert(!existsSync(join(f.directory, "weekly/latest.json")));
  writeFileSync(review, "private edit");
  const changed = f.run("review-notes", 1);
  assert.equal(changed.status, "attention");
  trace.push([repeat.status, "review edited", changed.status]);
  assert.equal(readFileSync(review, "utf8"), "private edit");
  assert.equal(f.count(), 2);
  assert(!read(f.out).checks.some((r: { reviewPath: string }) => r.reviewPath === row.reviewPath));
  checkChart("lecture-notes", "review", trace);
});

test("wrong binding, changed PDF, unknown lineage and symlink cannot trigger a reader", (t) => {
  const f = fixture(t);
  f.lesson();
  const link = f.pdf("link", lecture);
  const path = join(f.modulesRoot, link.target, link.path);
  rmSync(path);
  symlinkSync(join(f.modulesRoot, f.a.target, f.a.path), path);
  f.send({ ...f.a, target: "Y2S2/OTHER" }, f.b, link, {
    ...f.a,
    edition: sha256("bad"),
    sha256: sha256("wrong"),
  });
  const result = f.run("review-notes", 1);
  assert.equal(result.status, "attention");
  assert.equal(f.count(), 0);
  assert.deepEqual(read(f.out).checks, []);
  f.send(f.a, link);
  f.run("review-notes", 1);
  assert.equal(f.count(), 1);
  assert.equal(read(f.out).checks.length, 1);
});

test("week or topic alone never buys a comparison, and a private clip is ineligible", (t) => {
  const f = fixture(t);
  f.lesson();
  f.send(f.pdf("other", "Magnetic flux through a closed loop in an external field."));
  f.run();
  assert.equal(f.count(), 0);
  assert.deepEqual(read(f.out).checks, []);
  f.lesson(8, "Tutorial");
  f.send(f.a);
  f.run();
  assert.equal(f.count(), 0);
  f.lesson(8);
  f.send({ ...f.a, week: null });
  f.run();
  assert.equal(f.count(), 1);
  f.cfg.courses[0]!.enabled = false;
  f.save();
  assert.equal(f.run().status, "disconnected");
  assert.equal(f.run("status").notes.status, "disconnected");
  assert.equal(f.count(), 1);
});

test("unsupported transcript wording stays out, then valid notes retry in the same slot", (t) => {
  const f = fixture(t);
  f.lesson();
  f.send(f.a);
  f.readerOutput("invented phrase");
  const rejected = f.run("review-notes", 1);
  assert.equal(f.count(), 1);
  assert.deepEqual(read(f.out).checks, []);
  f.readerOutput();
  const accepted = f.run("review-notes", 0);
  const cached = f.run("review-notes", 0);
  assert.equal(f.count(), 2);
  assert.equal(read(f.out).checks.length, 1);
  checkChart("lecture-notes", "retry", [
    ["unchecked", "unsupported wording", rejected.status],
    [rejected.status, "valid same-slot retry", accepted.status],
    [accepted.status, "cached replay", cached.status],
  ]);
});

test("a settled weekly slot still accepts a late source with no campus or schedule write", async (t) => {
  const f = fixture(t);
  f.lesson();
  f.send(f.a);
  const config = await loadConfig(f.root, f.file);
  const weekly = join(f.directory, "weekly-slot.json");
  const claim = JSON.stringify({
    schemaVersion: 1,
    kind: "weekly",
    slot: slot("weekly", new Date("2026-12-29T00:00:00.000Z")),
    roster: sha256(
      JSON.stringify(config.courses.map((s) => [s.siteId, s.destinationSha256, false])),
    ),
    attempts: 1,
    settled: true,
  });
  writeFileSync(weekly, claim);
  await locked(f.directory, async () => assert.equal(f.run("weekly-due", 75).status, "skipped"));
  assert.equal(f.count(), 0);
  assert.equal(f.run("weekly-due").status, "not-due");
  const first = read(f.out).checks[0];
  const library = join(f.cfg.libraryRoot, "Recordings.html");
  assert(readFileSync(library, "utf8").includes(first.reviewSha256));
  f.send(f.a, f.b);
  const late = f.run("weekly-due");
  assert.equal(late.status, "not-due");
  assert.equal(late.notes.suggested, 2);
  assert.match(readFileSync(library, "utf8"), /Week 8 · Annotated lecture notes/);
  const status = f.run("status", 1);
  assert.equal(status.notes.suggested, 2);
  assert.equal(status.mediaUsage.calls, 2);
  assert(!existsSync(join(f.root, "requests.txt")));
  assert.equal(f.count(), 2);
  assert(!existsSync(join(f.directory, "weekly/latest.json")));
  assert(!existsSync(join(f.directory, "latest.json")));
  assert.equal(readFileSync(weekly, "utf8"), claim);
  writeFileSync(f.feed, "{}");
  assert.equal(f.run("weekly-due", 1).status, "not-due");
  assert.equal(f.run("status", 1).notes.status, "attention");
  assert.equal(read(f.out).checks.length, 2);
  rmSync(f.feed);
  assert.equal(f.run().status, "waiting");
  assert.equal(f.count(), 2);
  assert(readFileSync(library, "utf8").includes(first.reviewSha256));
});

test("registration moves during the turn and a verified cached result recovers without a second call", (t) => {
  const f = fixture(t);
  f.lesson();
  f.send(f.a);
  f.readerOutput("height free", "fs.appendFileSync(" + JSON.stringify(f.feed) + ",' ');");
  const mismatch = f.run("review-notes", 1);
  assert.equal(mismatch.status, "attention");
  assert(!existsSync(f.out));
  assert.equal(f.count(), 1);
  f.readerOutput();
  assert.equal(f.run().suggested, 1);
  assert.equal(f.count(), 1);
  const file = join(f.modulesRoot, f.a.target, f.a.path);
  const original = readFileSync(file);
  writeFileSync(file, Buffer.alloc(original.length, 61));
  f.run("review-notes", 1);
  assert.deepEqual(read(f.out).checks, []);
  writeFileSync(file, original);
  assert.equal(f.run().suggested, 1);
  assert.equal(f.count(), 1);
  const duplicate = f.pdf("duplicate", lecture);
  f.send(f.a, duplicate);
  f.run();
  assert.equal(f.count(), 1);
  assert.equal(
    new Set(read(f.out).checks.map((r: { reviewSha256: string }) => r.reviewSha256)).size,
    1,
  );
});

test("an edited transcript, media, timing or local lecture blocks replay until exact recovery", (t) => {
  const f = fixture(t);
  f.lesson();
  f.send(f.a);
  f.run();
  const folder = dirname(f.markdownPath);
  for (const p of [
    f.markdownPath,
    f.textPath,
    join(f.site, "original.mp4"),
    join(folder, read(join(folder, "Lesson.json")).timedTextSha256 + ".txt"),
  ]) {
    const original = readFileSync(p);
    writeFileSync(p, Buffer.alloc(original.length, 88));
    assert.equal(f.run("review-notes", 1).status, "attention");
    assert.deepEqual(read(f.out).checks, []);
    assert.equal(f.count(), 1);
    assert.deepEqual(readFileSync(p), Buffer.alloc(original.length, 88));
    writeFileSync(p, original);
  }
  assert.equal(f.run().suggested, 1);
  assert.equal(f.count(), 1);
});

test("all two-edition registrations require an enrolled lecture, the right target and an acyclic lineage", async (t) => {
  const f = fixture(t);
  const config = await loadConfig(f.root, f.file);
  const candidate = (...sources: unknown[]) =>
    registrations(
      config,
      Buffer.from(
        JSON.stringify({
          schemaVersion: 1,
          producer: "academic-os",
          kind: "lecture-sources",
          sources,
        }),
      ),
    ).rows;
  let states = 0;
  for (const enabled of [true, false])
    for (const visual of [true, false])
      for (const pinned of [true, false])
        for (const bound of [true, false])
          for (const linked of [true, false]) {
            const site = config.courses[0]!;
            site.enabled = enabled;
            site.visualLessons = visual;
            config.lectureSources!.siteIds = pinned ? [site.siteId] : [sha256("elsewhere")];
            const a = { ...f.a, target: bound ? f.a.target : "Y1S1/AB1234" };
            const b = { ...f.b, relatedEdition: linked ? f.a.edition : sha256("lost") };
            const eligible = enabled && visual && pinned && bound;
            for (const rows of [
              [a, b],
              [b, a],
            ]) {
              assert.deepEqual(
                candidate(...rows)
                  .map((r) => r.edition)
                  .sort(),
                (eligible ? [a.edition, ...(linked ? [b.edition] : [])] : []).sort(),
              );
              states++;
            }
            assert.deepEqual(
              candidate(b, { ...a, role: "revision", relatedEdition: b.edition }),
              [],
            );
            assert.deepEqual(candidate(a, a, b), []);
            assert.deepEqual(candidate({ ...a, path: "15 Assignments/a.pdf" }), []);
          }
  assert.equal(states, 64);
});

test("similar vocabulary from a different slide cannot buy a reader call", (t) => {
  const f = fixture(t);
  f.lesson();
  f.send(f.a);
  const tool = join(f.root, "tesseract");
  writeFileSync(
    tool,
    "#!/bin/sh\necho 'The triangle inequality follows from the usual properties of norms and vectors.'\n",
  );
  const result = f.run();
  assert.equal(result.unmatched, 1);
  assert.equal(f.count(), 0);
  assert.equal(supported(lecture, "", "## Triangle\nThe base and height."), true);
  assert.equal(supported(lecture, "", ""), false);
});

test("note retries reuse review effort and keep accounting across scopes", async (t) => {
  const f = fixture(t);
  const config = await loadConfig(f.root, f.file);
  const start = "2026-12-29T00:00:00Z";
  const end = "2026-12-30T00:00:00Z";
  const reader = (date: string, scope: "weekly" | "manual" | "notes" = "notes") =>
    meteredReader(config, scope, randomUUID(), () => new Date(date))!;
  const batch = sha256("one");
  await reader(start).reserve(batch, "low", 2);
  const next = await reader(start).reserve(batch, "low", 2);
  next.observe({ input_tokens: 5000, output_tokens: 1000 });
  await next.finish(false);
  const ledger = read(join(f.directory, "media-usage/2026-12-28.json"));
  assert.deepEqual(
    ledger.attempts.map((a: { effort: string }) => a.effort),
    ["low", "medium"],
  );
  await reader(end).reserve(batch, "low", 2);
  await reader(end).reserve(sha256("two"), "low", 2);
  const manual = await reader(end, "manual").reserve(sha256("manual"), "low", 1);
  manual.observe({ input_tokens: 500, output_tokens: 10 });
  await manual.finish(true);
  await reader(end, "weekly").reserve(sha256("weekly"), "low", 1);
  assert.equal((await mediaUsage(config, new Date(end)))?.calls, 6);
  for (let i = 0; i < 5; i++) {
    const m = await reader(end).reserve(sha256("other" + i), "low", 2);
    m.observe({ input_tokens: 10, output_tokens: 10 });
    await m.finish(true);
  }
  await reader(end).reserve(sha256("excess"), "low", 2);
  assert.equal((await mediaUsage(config, new Date(end)))?.calls, 12);
  await reader("2027-01-04T01:00:00Z").reserve(batch, "low", 2);
});

test("an abstention is reusable and verified links work with the registrar offline", async (t) => {
  const f = fixture(t);
  f.lesson();
  f.readerOutput("");
  f.send(f.a);
  assert.equal(f.run().noChange, 1);
  f.readerOutput();
  f.send(f.a, f.b);
  assert.equal(f.run().suggested, 1);
  assert.equal(f.count(), 2);
  rmSync(f.feed);
  const config = await loadConfig(f.root, f.file);
  const site = config.courses[0]!,
    report = (await readReport(site))!;
  await verifyReviews(config, site, report);
  const link = read(f.out).checks[0];
  const file = join(f.site, link.reviewPath);
  writeFileSync(file, "do not touch");
  await assert.rejects(verifyReviews(config, site, report), /Preserve edits/);
  assert.equal(readFileSync(file, "utf8"), "do not touch");
});

test("invented pages, ambiguous excerpts and active content never become suggestions", () => {
  const views = [{ page: 8, at: 5, passages: [{ at: 1, speech: text, context: "" }] }];
  const check = {
    page: 8,
    heard: "height free",
    reading: "Height is three.",
    evidence: "Vertical leg.",
    screen: "Label three.",
  };
  assert.equal(checkedReading({ checks: [check] }, views, text).length, 1);
  for (const change of [
    { page: 7 },
    { heard: "made up content" },
    { reading: "<a>visit</a>" },
    { evidence: "[site](outside)" },
    { screen: "$\\htmlStyle{red}{x}$" },
  ]) {
    assert.throws(() => checkedReading({ checks: [{ ...check, ...change }] }, views, text));
  }
  assert.throws(() => checkedReading({ checks: [check] }, views, text + "\n" + text));
});
