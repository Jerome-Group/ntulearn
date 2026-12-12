import assert from "node:assert/strict";
import test from "node:test";
import type { Item } from "../src/ntulearn/client.ts";
import { itemPresentationOf } from "../src/ntulearn/content.ts";
import { safeSegment } from "../src/paths.ts";
import { contentDocument, htmlToMarkdown } from "../src/sync/markdown.ts";

test("preserves ordinary links, BBML labels and notes for online objects", () => {
  assert.equal(
    htmlToMarkdown(
      '<h1>Week 1</h1><p><b>Read</b> <a href="https://example.test/unit">this</a>.</p>' +
        '<a data-bbfile=\'{"linkName":"Handout.pdf"}\' href="/bbcswebdav/xid-1"></a>' +
        '<iframe src="/webapps/player"></iframe>',
    ),
    "# Week 1\n\n**Read** [this](https://example.test/unit).\n\n" +
      "[Handout.pdf](/bbcswebdav/xid-1)\n\n" +
      "> **Not copied** — an embedded `iframe` at /webapps/player. Open this item in NTULearn to see it.",
  );
});

test("strips script and neutralizes executable addresses in copied Markdown", () => {
  assert.equal(htmlToMarkdown('<script>discard()</script><p onclick="discard()">Text</p>'), "Text");
  for (const address of [
    "javascript:discard()",
    "java&#x73;cript&colon;discard()",
    "java&#9;script:discard()",
    "java&amp;#x73;cript:discard()",
    "javascript\\:discard()",
  ]) {
    for (const quote of ["", '"', "'"]) {
      assert.equal(htmlToMarkdown(`<a href=${quote}${address}${quote}>link</a>`), "[link](#)");
    }
    assert.equal(htmlToMarkdown(`<img src="${address}" alt="Diagram">`), "Diagram");
    assert.doesNotMatch(
      htmlToMarkdown(`<iframe src="${address}"></iframe>`),
      /discard|javascript/i,
    );
  }
  assert.equal(
    htmlToMarkdown('<a data-bbfile=\'{"title":"Lecture","url":"javascript:discard()"}\'></a>'),
    "[Lecture](#)",
  );
});

test("retains only a valid personal due date for an online assessment", () => {
  const assessment: Item = {
    id: "assessment",
    title: "Review",
    contentHandler: "resource/x-bb-asmt-test-link",
    contentDetail: {
      "resource/x-bb-asmt-test-link": {
        test: { assessment: { description: "Private" }, gradingColumn: { dueDate: "2026-04-10" } },
      },
    },
    genericReadOnlyData: { dueDate: "2026-04-30T23:59:00+08:00" },
  };
  const content = contentDocument(assessment, itemPresentationOf(assessment, "site"));
  assert.equal(
    content,
    "# Review\n\n## Assessment\n\n- Due: 2026-04-30T15:59:00.000Z\n\n" +
      "This assessment is online only. Questions, attempts, answers, grades, and submissions are not copied.\n\n" +
      "[Open course in NTULearn](https://ntulearn.ntu.edu.sg/ultra/courses/site/outline)\n",
  );
  const invalid = { ...assessment, genericReadOnlyData: { dueDate: "2026-02-29T10:00:00Z" } };
  assert.equal(contentDocument(invalid, itemPresentationOf(invalid, "site")), "");
});

test("keeps the revision marker only for a confirmed link within this course", () => {
  const link: Item = {
    id: "link",
    title: "Weekly discussion",
    contentHandler: "resource/x-bb-courselink",
    contentDetailUrl: "/learn/api/v1/courses/site/contents/discussion",
    contentDetail: {
      "resource/x-bb-courselink": {
        courseContent: "link",
        linkSourceTable: "CONTENT",
        linkSourceId: "discussion",
      },
    },
  };
  const presentation = itemPresentationOf(link, "site");
  assert.match(
    contentDocument(link, presentation),
    /<!-- ntulearn: course-link target=discussion -->/,
  );
  for (const contentDetailUrl of [
    "/learn/api/v1/courses/other/contents/discussion",
    "/wrong/../learn/api/v1/courses/site/contents/discussion",
    "/learn/api/v1/courses/site/contents/discussion?",
    "https://example.test/learn/api/v1/courses/site/contents/discussion",
  ]) {
    assert.equal(itemPresentationOf({ ...link, contentDetailUrl }, "site"), null);
  }
});

test("normalizes local segments and removes separators and dot-only names", () => {
  assert.equal(safeSegment("  Ａ/Deck\\part:1  "), "A_Deck_part_1");
  assert.equal(safeSegment(".."), "untitled");
});

test("online assessments without a due date retain a card without guessing a deadline", () => {
  for (const handler of ["resource/x-bb-asmt-test-link", "resource/x-bb-asmt-survey-link"]) {
    const item = {
      id: "review",
      title: "Review",
      contentHandler: handler,
      contentDetail: { [handler]: { test: {} } },
    };
    const content = contentDocument(item, itemPresentationOf(item, "one"));
    assert.match(content, /online only/);
    assert.match(content, /courses\/one\/outline/);
    assert.doesNotMatch(content, /Due:|gradebook/i);
  }
});

test("superscripts and subscripts survive math topic extraction without active attributes", () => {
  const result = htmlToMarkdown('<p>ℝ<sup onclick="x()">n</sup> and y<sub>i+1</sub>.</p>');
  assert.equal(result, "ℝ<sup>n</sup> and y<sub>i+1</sub>.");
});
