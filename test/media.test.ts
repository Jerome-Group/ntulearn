import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { embeddedLinks, retainedCandidates, recordingLinks } from "../src/media/embeds.ts";
import { localHref, view } from "../src/media/index.ts";
import { verifyPairs } from "../src/media/library.ts";
import { frameMatches, shareStatus } from "../src/media/players.ts";
import { cardDuration, attachmentType, sessionDay } from "../src/media/provider.ts";
import { parseSpeech, probeResult, providerText, timedWords } from "../src/media/speech.ts";
import { sha256 } from "../src/sync/files.ts";

test("only accept intelligible timed speech and a playable full-length video", () => {
  const input = {
    format: { duration: "120" },
    streams: [
      { codec_type: "video", width: 1280, height: 720, duration: "120" },
      { codec_type: "audio", duration: "119.98" },
    ],
  };
  assert.equal(probeResult(input, 120).duration, 120);
  assert.throws(() => probeResult(input, 180), /duration/i);
  assert.throws(() => probeResult({ ...input, streams: [input.streams[0]] }), /audio/i);
  assert.throws(() => probeResult({ ...input, streams: [input.streams[1]] }), /video/i);
  assert.throws(
    () =>
      probeResult({
        ...input,
        streams: [input.streams[0], { codec_type: "audio", duration: "15" }],
      }),
    /duration/i,
  );
  const sample = { transcription: [{ offsets: { from: 0, to: 2400 }, text: " x is 2." }] };
  assert.deepEqual(parseSpeech(sample), [{ start: 0, end: 2.4, text: "x is 2." }]);
  const sounds = ["[MUSIC PLAYING]", "[MUSIC]", "[BLANK_AUDIO]", "Right."].map((text, i) => ({
    text,
    offsets: { from: i * 1000, to: i * 1000 + 1000 },
  }));
  assert.deepEqual(parseSpeech({ transcription: sounds }), [
    { start: 0, end: 2, text: "[music]" },
    { start: 3, end: 4, text: "Right." },
  ]);
  assert.throws(() => parseSpeech({ transcription: [] }));
  assert.throws(() =>
    parseSpeech({ transcription: [{ offsets: { from: 1, to: 1 }, text: "Sorry" }] }),
  );
});

test("untimed provider attachments keep corrections and technical punctuation and flag loops", () => {
  const line = "Let  f(x) = 3. No,  sorry, f(x) = 4. So take x = 3. ";
  assert.equal(providerText(line, 9).text, "Let f(x) = 3. No, sorry, f(x) = 4. So take x = 3.\n");
  assert.equal(providerText(line, 9).issues.length, 0);
  assert(providerText(line, 7200).issues.length);
  assert(providerText("Now we integrate. ".repeat(30), 8).issues.length);
  assert(providerText("<html>Sign in</html>", 10).issues.length);
});

test("gallery positions, publication and availability cannot stand in for the session", () => {
  assert.equal(cardDuration("A video 12 of 15\n\n01:59:57\nduration 1 hour"), 7197);
  assert.equal(cardDuration("Duration\n59:59"), 3599);
  assert.equal(cardDuration("10:92"), undefined);
  assert.equal(sessionDay("26S1-AB1234-LEC-TUE", "11 August, 2026"), "2026-08-11");
  assert.equal(sessionDay("26S1-AB1234-LEC-FRI", "11 August, 2026"), undefined);
  assert.equal(sessionDay("Recorded lecture", "11 August, 2026"), undefined);
  assert.equal(attachmentType("Download 123 - 0_test1234 - PID 224.txt", "0_test1234"), "txt");
  assert.equal(attachmentType("Download 123 - 0_test1234 - PID 224.txt", "0_mismatch"), undefined);
  assert.equal(attachmentType("Download script.js", "0_test1234"), undefined);
});

test("only course-supplied supported player links can pair with a retained file", () => {
  const url =
    "https://ntulearnv1.ntu.edu.sg/browseandembed/index/media/entryid/0_example1/showDescription/false/playerSkin/12345/";
  const expected =
    "https://api.sg.kaltura.com/p/123/sp/456/embedIframeJs/uiconf_id/123/partner_id/123?iframeembed=true&entry_id=0_example2";
  const body =
    "[Lecture](" +
    url +
    ")\n" +
    url +
    "\n" +
    expected +
    "\n" +
    url.replace("ntu.edu.sg", "example.test") +
    "\n" +
    url.replace("0_example1", "0_example3") +
    "?token=bad";
  assert.deepEqual(
    embeddedLinks(body).map((v) => v.id),
    ["0_example1", "0_example2"],
  );
  assert.equal(embeddedLinks(expected.replace("/p/123", "/admin")).length, 0);
  assert.deepEqual(retainedCandidates("01 Lectures/02 Intro v2.0.md"), [
    "01 Lectures/02 Intro v2.0.mp4",
    "01 Lectures/02 Intro v2.mp4",
  ]);
});

test("recording evidence rejects swapped sites, stale text, duplicate IDs and escaping links", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lecture "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const site = { siteId: sha256("one"), destination: root };
  const sample = {
    id: "recording",
    title: "Lecture",
    week: 1,
    date: "2026-08-11",
    purpose: "Lecture",
    notes: "",
    videoPath: join(root, "Local session.mp4"),
    videoSha256: sha256("movie"),
    textPath: join(root, "Speech.txt"),
    textSha256: sha256("Words spoken in class."),
  };
  const report = { ...site, status: "complete", recordings: [sample], errors: [] };
  await writeFile(sample.videoPath, "movie");
  await writeFile(sample.textPath, "Words spoken in class.");
  assert.equal(await verifyPairs(site, report), 1);
  await assert.rejects(verifyPairs(site, { ...report, siteId: sha256("two") }));
  await assert.rejects(verifyPairs(site, { ...report, recordings: [sample, sample] }));
  const alias = join(root, "other");
  await symlink(sample.textPath, alias);
  await assert.rejects(
    verifyPairs(site, { ...report, recordings: [{ ...sample, textPath: alias }] }),
  );
  await assert.rejects(
    verifyPairs(site, {
      ...report,
      recordings: [{ ...sample, textPath: join(root, "..", "other") }],
    }),
  );
  await writeFile(sample.textPath, "changed");
  await assert.rejects(verifyPairs(site, report));
});

test("word timings must agree with the transcript and surface gaps", () => {
  const sample = "The first condition is x ≥ 0. The second one is different.";
  const words = sample.split(" ").map((w, i) => ({ w, t: "word", s: i * 500, e: i * 500 + 450 }));
  const ok = timedWords(sample, words, 6);
  assert.equal(ok.text, "[00:00:00] " + sample + "\n");
  assert.deepEqual(ok.issues, []);
  const late = words.map((r, i) => (i < 6 ? r : { ...r, s: r.s + 120000, e: r.e + 120000 }));
  const checked = timedWords(sample, late, 126);
  assert.match(checked.text, /00:02:03/);
  assert(checked.issues.length);
  assert.throws(() => timedWords(sample + " A correction.", words, 6));
  assert.throws(() => timedWords(sample, [...words].reverse(), 6));
  assert.throws(() =>
    timedWords(
      sample,
      words.map((r) => ({ ...r, s: -1 })),
      6,
    ),
  );
});

test("a frame in the right document still needs the right player identity", () => {
  const url =
    "https://ntulearnv1.ntu.edu.sg/browseandembed/index/media-redirect/entryid/0_example1/showDescription/false";
  assert(frameMatches(url, "0_example1"));
  assert(!frameMatches(url, "0_example2"));
  assert(!frameMatches(url.replace("ntu.edu.sg", "example.test"), "0_example1"));
  assert(!frameMatches(url.replace("entryid", "other"), "0_example1"));
});

test("a private index only links the right local files and does not inject a title", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "gallery "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "a #1 <talk>.mp4");
  assert.equal(localHref(root, path), "./a%20%231%20%3Ctalk%3E.mp4");
  assert.throws(() => localHref(root, join(root, "..", "another.mp4")));
  const name = join(root, "Recordings.html");
  await view(root, '<script src="danger">', "");
  const html = await readFile(name, "utf8");
  assert(!html.includes("<script"));
  assert(html.includes("&lt;script"));
  await writeFile(name, html + "\nPersonal annotation.");
  await assert.rejects(view(root, "Updated", ""), /edit/i);
});

test("read only course recording shares and separate them from meeting and sign-in links", () => {
  const zoom = "https://ntu-sg.zoom.us/rec/share/synthetic-not-a-real-recording";
  const sp = "https://entuedu-my.sharepoint.com/:v:/g/personal/example/synthetic-recording";
  const all = [
    zoom,
    zoom + "?startTime=42",
    sp,
    zoom.replace("/rec/share/", "/j/"),
    zoom.replace("ntu-sg.", "other."),
    sp.replace(":v:", ":b:"),
    sp.replace(".com", ".com.invalid"),
    zoom + "?originRequestUrl=https://example.org",
  ];
  const links = recordingLinks(all.map((s) => "[Tutorial](" + s + ")").join("\n"));
  assert.deepEqual(
    links.map((r) => r.provider),
    ["Zoom", "SharePoint"],
  );
  assert.equal(links[0]!.url, zoom);
  assert(!links[0]!.id.includes("synthetic"));
  assert.deepEqual(recordingLinks(zoom + "?originRequestUrl=https://example.org"), []);
  assert.equal(
    shareStatus("Zoom", zoom, "Sign In. This recording does not exist. Download"),
    "Recording no longer available.",
  );
  assert.match(shareStatus("Zoom", "https://us02web.zoom.us/signin", "Sign in")!, /sign-in/i);
  assert.match(
    shareStatus("SharePoint", "https://login.microsoftonline.com/", "Sign in")!,
    /sign-in/i,
  );
  assert.match(
    shareStatus("SharePoint", "https://different.sharepoint.com/", "Play")!,
    /destination/i,
  );
  assert.equal(shareStatus("Zoom", zoom, "Play recording"), undefined);
});

test("a brief repetition in a long timed lecture stays in the draft without certifying the captions", () => {
  function timed(text: string) {
    const words = text
      .trim()
      .split(/\s+/)
      .map((w, i) => ({ t: "word", w, s: i * 300, e: i * 300 + 200 }));
    return timedWords(text, words, words.length * 0.3);
  }
  const text =
    Array.from({ length: 100 }, (_, i) => "Consider variable " + i + " in the next example.").join(
      " ",
    ) + " Repeat this. Repeat this. Repeat this. Repeat this. Now solve.";
  const short = timed(text);
  assert(short.issues.some((i) => i.includes("brief")));
  assert(short.text.includes("Repeat this. Repeat this."));
  assert(
    timed("Repeat this. ".repeat(120)).issues.some((i) => i.includes("Repetitive transcript")),
  );
});

test("a local reading must match the caption context and expose a real numeric conflict", async () => {
  const { numericConflict } = await import("../src/media/speech.ts");
  const reference = "How to prove that the result is wrong.";
  assert.deepEqual(numericConflict(reference, "Okay. How to prove that the result is 7."), {
    heard: "prove that the result is wrong",
    reading: "prove that the result is 7",
  });
  assert.equal(numericConflict(reference, "Some other result is 7."), null);
  assert.equal(numericConflict(reference, reference), null);
  assert.equal(
    numericConflict(
      reference,
      "How to prove that the result is wrong. How to prove that the result is 7.",
    ),
    null,
  );
});
