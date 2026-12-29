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
  assert.equal(check(">\x60nstart = 3)\x60"), "\x60nstart = 3)\x60");
  assert.equal(check("> 50 observations"), "&#62; 50 observations");
  assert.equal(check("\x60x > y\x60"), "\x60x > y\x60");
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
  assert.match(body, /^## First line$/m);
  assert.doesNotMatch(body, /\d+:\d\d:\d\d/);
  assert.match(
    body,
    /\$x=4\$[\s\S]*Take x equal[\s\S]*Second line[\s\S]*Now revise[\s\S]*Thank you/,
  );
  assert.deepEqual(
    body
      .split("\n")
      .filter((s) => s.startsWith("> "))
      .map((s) => s.slice(2)),
    ["Take x equal to four.", "Now revise.", "Thank you."],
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

test("omit cue times but keep the gap and a spoken clock time", () => {
  const body = composeLesson(
    "[00:00:01] Meet at 10:30.\n\n[00:01:01 – 00:03:02] [No captions in this interval.]\n\n[00:03:02] Return.",
    [{ at: 200, heading: "Next steps", body: "Read chapter 3." }],
    [[30, 182]],
  );
  assert.match(body, /Meet at 10:30\./);
  const multiline = composeLesson("[00:00:10] First\n[00:00:11-00:00:13] Second.", []);
  assert.match(multiline, /> First\n> Second\./);
  assert.doesNotMatch(multiline, /\d+:\d\d:\d\d/);
  assert.match(body, /No captions in this interval/);
  assert.match(body, /blank/i);
  assert.doesNotMatch(body, /\d+:\d\d:\d\d/);
});

test("display math stays separate from the next exercise in Markdown readers", () => {
  const check = (body: string) =>
    validateBoard(
      { pages: [{ frame: 1, heading: "Examples", body, figure: null }], skipped: "" },
      1,
    ).pages[0]!.body;
  const raw = "Let $ x\\coloneqq2 $.\n$$x=2\\tag{1}$$\n(b) Next $y$ and `v$x`.";
  const expected = "Let $x\\mathrel{:=}2$.\n\n$$\nx=2\\qquad(1)\n$$\n\n**(b)** Next $y$ and `v$x`.";
  assert.equal(check(raw), expected);
  assert.equal(check(expected), expected);
  const work = check("$\\cancel{x}$ and $\\boldsymbol{v}$");
  assert.match(work, /\\underbrace\{x\}/);
  assert.match(work, /\\mathbf\{v\}/);
  assert.throws(() => check("\\[x^2\\]"), /delimiters/);
  assert.throws(() => check("$\\cancel{\\frac{1}{2}}$"), /underbraces/);
  assert.equal(check("$\\boldsymbol\\alpha\\boldsymbol\\cdot x$"), "$\\mathbf{\\alpha}\\cdot x$");
  assert.equal(check("$$x\\tag{A.1}$$\n$$y$$"), "$$\nx\\qquad(A.1)\n$$\n\n$$\ny\n$$");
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

test("caption checks never change speech or silently attach ungrounded suggestions", () => {
  const text = "[00:00:01] The order function vanishes.\n\n[00:00:05] The lecturer stops.";
  const steps = [{ at: 4, heading: "Symmetry", body: "The integrand is odd." }];
  const checks = [
    { heard: "order function", reading: "The slide says odd function." },
    { heard: "missing term", reading: "Unrelated claim." },
  ];
  const md = composeLesson(text, steps, [], checks);
  assert.match(md, /> The order function vanishes\.\n\n\*\*Caption check/);
  assert.match(md, /slide says odd function/);
  assert.doesNotMatch(md, /Unrelated claim/);
  assert.equal(md.split("\n").filter((line) => line.startsWith(">")).length, 2);
});
