import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCaptions, render } from "../src/media/text.ts";
import type { Cue } from "../src/media/text.ts";

test("WebVTT metadata and cue markup are removed while voices and notation survive", () => {
  const body = [
    "\uFEFFWEBVTT",
    "Kind: captions",
    "",
    "NOTE metadata, not dialogue",
    "",
    "STYLE",
    "::cue { color: white; }",
    "",
    "line-one",
    "00:00.000 --> 00:03.250 align:start position:0%",
    "<v First speaker><c.color>When x &lt; y,</c> then x + 1 &le; y + 1.</v>",
    "",
    "00:03.250 --> 00:07.000",
    "<v Second speaker>Use &#x03b8; <00:03.400>for the angle.</v>",
  ].join("\r\n");
  const cues = parseCaptions(body);
  assert.deepEqual(cues, [
    { start: 0, end: 3.25, text: "First speaker: When x < y, then x + 1 ≤ y + 1." },
    { start: 3.25, end: 7, text: "Second speaker: Use θ for the angle." },
  ]);
  assert.deepEqual(render(cues, 7), {
    text: "[00:00:00] First speaker: When x < y, then x + 1 ≤ y + 1.\n\n[00:00:03] Second speaker: Use θ for the angle.\n",
    issues: [],
  });
});

test("SRT settings, wrapped lines, punctuation, honest corrections and speaker breaks", () => {
  const body = [
    "1",
    "00:00:00,000 --> 00:00:04,000 X1:10",
    "<i>- Assume f(x) = 5</i> .",
    "I mean f(x) = 6.",
    "- Under that assumption, continue.",
    "",
    "2",
    "00:00:05,000 --> 00:00:09,000",
    "Then use the same procedure.",
  ].join("\n");
  assert.deepEqual(render(parseCaptions(body), 9), {
    text: "[00:00:00] - Assume f(x) = 5. I mean f(x) = 6.\n- Under that assumption, continue. Then use the same procedure.\n",
    issues: [],
  });
});

test("drops rolling overlaps and preserves a later genuine repeat", () => {
  const cues: Cue[] = [
    { start: 0, end: 2, text: "We start with the first case" },
    { start: 1.5, end: 4, text: "with the first case. Then use the second case." },
    { start: 4, end: 6, text: "Then use the second case." },
  ];
  assert.deepEqual(render(cues, 6), {
    text: "[00:00:00] We start with the first case. Then use the second case. Then use the second case.\n",
    issues: [],
  });
});

test("keeps a spoken correction and the original statement", () => {
  const cues: Cue[] = [
    { start: 0, end: 3, text: "The side length is seven." },
    { start: 2.8, end: 5, text: "The side length is six, rather." },
    { start: 9.25, end: 11, text: "Now we can compare the areas." },
  ];
  assert.deepEqual(render(cues, 12), {
    text: "[00:00:00] The side length is seven. The side length is six, rather.\n\n[00:00:09] Now we can compare the areas.\n",
    issues: [],
  });
});

test("removes a short rolling prefix within the same speaker", () => {
  const cues: Cue[] = [
    { start: 0, end: 3, text: "Speaker: Consider x" },
    { start: 2, end: 5, text: "Speaker: Consider x + y." },
  ];
  assert.deepEqual(render(cues, 5), { text: "[00:00:00] Speaker: Consider x + y.\n", issues: [] });
});

test("rejects empty, non-caption, malformed and backwards cue input", () => {
  for (const input of [
    "",
    "WEBVTT\n\nNOTE no cues here",
    "<html>Access denied</html>",
    "WEBVTT\n00:00.000 --> 00:01.000\nNo blank line.",
    "WEBVTT\n\n00:01.000 --> 00:00.000\nBackwards.",
    "WEBVTT\n\n00:68.000 --> 00:69.000\nInvalid seconds.",
    "WEBVTT\n\n00:00.000 --> 00:01.000\nFirst cue.\n00:01.000 --> 00:02.000\nSecond cue.",
    "1\n00:00:01,000 --> 00:00:03,000\n<i></i>",
    "1\n00:00:01,000 --> 00:00:03,000\nGood caption.\n\nBad cue",
  ]) {
    assert.throws(() => parseCaptions(input), Error);
  }
});

test("flags incomplete coverage, a long gap and a duration mismatch with usable text present", () => {
  const cues: Cue[] = [
    { start: 1, end: 12, text: "The proof begins with this observation." },
    { start: 120, end: 130, text: "We now finish the last step." },
  ];
  const result = render(cues, 100);
  assert.match(result.text, /The proof begins/);
  assert.match(result.issues.join("\n"), /duration/i);
  assert.match(result.issues.join("\n"), /coverage/i);
  assert.match(result.issues.join("\n"), /gap/i);
});

test("rejects player text and flags sparse results, even with full timing coverage", () => {
  const junk = render(
    [{ start: 0, end: 40, text: "Skip to main content\nPress ESC to exit full screen." }],
    40,
  );
  assert.equal(junk.text, "");
  assert.match(junk.issues.join("\n"), /junk/i);

  const sparse = render([{ start: 0, end: 130, text: "Okay." }], 130);
  assert.match(sparse.text, /Okay\./);
  assert.match(sparse.issues.join("\n"), /sparse/i);

  const inaudible = render([{ start: 0, end: 1, text: "Speaker: [inaudible]" }], 1);
  assert.match(inaudible.text, /\[inaudible\]/);
  assert.match(inaudible.issues.join("\n"), /sparse/i);
});

test("compacts obvious recognition loops but requires review of the affected audio", () => {
  const phrase = "The same phrase.";
  const loop = render([{ start: 0, end: 16, text: Array(4).fill(phrase).join(" ") }], 16);
  assert.equal(loop.text, "[00:00:00] The same phrase.\n");
  assert.match(loop.issues.join("\n"), /loop/i);

  const repeatedCues = render(
    Array.from({ length: 4 }, (_, index) => ({
      start: 4 * index,
      end: 4 * (index + 1),
      text: phrase,
    })),
    16,
  );
  assert.equal(repeatedCues.text, "[00:00:00] The same phrase.\n");
  assert.match(repeatedCues.issues.join("\n"), /loop/i);
});
