import test from "node:test";
import assert from "node:assert/strict";
import { captionWindow, partition, validateBoard } from "../src/media/board.ts";
import { teaching } from "../src/media/session.ts";
import { composeLesson, figureTime } from "../src/media/visual.ts";

test("the board reader gets each captured frame once and only nearby captions", () => {
  const times = Array.from({ length: 50 }, (_, i) => i * 60 + 1);
  const groups = partition(times);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.flat(), times);
  assert(groups.every((g) => g.length <= 24));
  assert.equal(
    captionWindow("[00:00:00] Early\n\n[00:04:01] Question 2\n\n[00:05:00] Late", 240, 287),
    "[00:04:01] Question 2",
  );
  assert.equal(captionWindow("A short lesson.", 1, 10), "A short lesson.");
});
test("the visual record binds every step and crop to a supplied frame", () => {
  const page = { frame: 1, heading: "Integral", body: "Take $u=x^2$.", figure: null };
  const check = (pages: unknown[]) => validateBoard({ pages, skipped: "" }, 2);
  assert.equal(check([page]).pages.length, 1);
  assert.throws(() => check([]));
  assert.throws(() => check([page, page]));
  assert.throws(() => check([{ ...page, frame: 3 }]));
  assert.throws(() => check([{ ...page, body: "[unsafe](file:///path)" }]));
  assert.throws(() =>
    check([{ ...page, figure: { alt: "Axes", left: 300, right: 100, top: 2, bottom: 320 } }]),
  );
});

test("a displayed product of brackets and R column types survive safe Markdown", () => {
  const check = (body: string) =>
    validateBoard({ pages: [{ frame: 1, heading: "Product", body, figure: null }], skipped: "" }, 1)
      .pages[0]!.body;
  assert.equal(
    check("Fares in S$10. They differ by S$15."),
    "Fares in S&#36;10. They differ by S&#36;15.",
  );
  assert.equal(check("Tickets cost $1.80 each, $90."), "Tickets cost &#36;1.80 each, &#36;90.");
  assert.equal(
    check("$120,000–$130,000. $12,789, $20,000 and $25,900 are prices."),
    "&#36;120,000–&#36;130,000. &#36;12,789, &#36;20,000 and &#36;25,900 are prices.",
  );
  assert.equal(
    check("`S$5`, `d$x`, $12,345$ and $1, 2, 3$."),
    "`S$5`, `d$x`, $12,345$ and $1, 2, 3$.",
  );
  assert.equal(check("$x\x00\\in D$ and $f(t)\x1fdt$"), "$x \\in D$ and $f(t) dt$");
  assert.throws(() => check("$\x18$18.4525"), /control/);
  assert.equal(check("$[a+b](x)$"), "$[a+b] (x)$");
  assert.equal(check("`<fct> <dbl> <int>`"), "`<fct> <dbl> <int>`");
  assert.throws(() => check("`<script>alert(1)</script>`"));
  assert.throws(() => check("`<fct onclick='go'>`"));
  assert.throws(() => check("[name](somewhere)"));
  assert.throws(() => check("$<img src='somewhere'>$"));
});

test("each supplied paragraph appears once alongside the visible work up to its frame", () => {
  const input =
    "[00:00:00] Take x equal to four.\n\n[00:02:05] Now revise.\n\n[00:09:11] Thank you.";
  const pages = [
    { at: 120, heading: "First line", body: "$x=4$" },
    { at: 258, heading: "Second line", body: "$x=5$" },
  ];
  const body = composeLesson(input, pages);
  assert.match(body, /00:00:00.*00:02:00 · First line/);
  assert.match(
    body,
    /\$x=4\$[\s\S]*Take x equal[\s\S]*Second line[\s\S]*Now revise[\s\S]*Thank you/,
  );
  assert.deepEqual(
    body
      .split("\n")
      .filter((s) => s.startsWith("> "))
      .map((s) => s.slice(2)),
    input.split("\n\n"),
  );
  assert.match(composeLesson(input, []), /No readable.*screen/);
  assert.match(composeLesson("Without time labels.", pages), /Without time labels/);
  const unsafe = composeLesson(
    "[00:00:02] <b> [click](file:///private) $code$ and ![a](remote)",
    pages,
  );
  assert.doesNotMatch(unsafe, /<b>|\]\(|file:|\$code\$/);
  assert.doesNotMatch(composeLesson("A paragraph.", []), /\b00:00:00\b/);
});

test("only a teaching session qualifies for a visual transcript", () => {
  const auto = {};
  assert(teaching(auto, "Tutorial 3", "", null));
  assert(teaching(auto, "Midterm_Review", "", null));
  assert(teaching(auto, "LEC02", "", null));
  assert(teaching(auto, "Topic 1", "03 Video Lectures/07 Lecture 07", null));
  assert(teaching(auto, "Replacement", "", "Lecture Part 2"));
  assert(!teaching(auto, "Introduction", "ICC/Orientation", null));
  assert(!teaching({ visualLessons: false }, "Tutorial", "", null));
  assert(!teaching(auto, "Assignment submission instructions", "", null));
});

test("a revisited slide keeps its true frame and sorts with earlier working", () => {
  const make = (frame: number) => ({
    frame,
    heading: "Step " + String(frame),
    body: "$x$",
    figure: null,
  });
  assert.deepEqual(
    validateBoard({ pages: [make(2), make(1)], skipped: "" }, 2).pages.map((p) => p.frame),
    [1, 2],
  );
});

test("use the settled diagram before a final fade", () => {
  assert.equal(figureTime(61.5, 61.69), 59.5);
  assert.equal(figureTime(61.5, 85), 61.5);
  assert.equal(figureTime(0.5, 0.6), 0.5);
});
