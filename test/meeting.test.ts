import assert from "node:assert/strict";
import test from "node:test";
import { session } from "../src/media/session.ts";

const weekStarts = [
  "2026-08-10",
  "2026-08-17",
  "2026-08-24",
  "2026-08-31",
  "2026-09-07",
  "2026-09-14",
  "2026-09-21",
  "2026-10-05",
  "2026-10-12",
  "2026-10-19",
  "2026-10-26",
  "2026-11-02",
  "2026-11-09",
];

test("session title dates fill the offering's teaching weeks", () => {
  for (const title of [
    "Lecture 2026-08-12",
    "Lecture 12 August 2026",
    "Lecture_20260812",
    "Lecture 12/08/2026",
    "Week 1 - 2026-08-12 Lecture",
  ]) {
    assert.deepEqual(session({ title, weekStarts }), {
      date: "2026-08-12",
      week: 1,
      purpose: "Lecture",
      notes: "",
    });
  }
  assert.equal(session({ title: "Lab 10/12/2026" }).date, "2026-12-10");
  assert.equal(session({ title: "Lab 2024-02-29" }).date, "2024-02-29");
});

test("confirmed timestamps are assigned to the Singapore calendar day", () => {
  const title = "Lecture 2026-10-05";
  for (const recordedAt of ["2026-10-04T16:30:00Z", "2026-10-04T23:30+0700", "2026-10-05"]) {
    assert.deepEqual(session({ title, recordedAt, weekStarts }), {
      date: "2026-10-05",
      week: 8,
      purpose: "Lecture",
      notes: "",
    });
  }
  assert.equal(
    session({ title: "Lecture", recordedAt: "2026-10-05T02:00:00+10:00" }).date,
    "2026-10-05",
  );
  assert.equal(
    session({ title: "Lecture", recordedAt: "2026-10-05T01:00:00+10:00" }).date,
    "2026-10-04",
  );
});

test("date conflicts and impossible dates remain unresolved", () => {
  const disagreement = session({
    title: "Lecture 2026-10-12",
    recordedAt: "2026-10-11",
    weekStarts,
  });
  assert.equal(disagreement.date, null);
  assert.equal(disagreement.week, null);
  assert.match(disagreement.notes, /Conflicting session dates/);
  assert.equal(session({ title: "Lecture 20261012 13 Oct 2026" }).date, null);
  assert.equal(session({ title: "Lecture 20261012 12 Oct 2026" }).date, "2026-10-12");
  for (const title of ["Lecture 2026-02-29", "Tutorial 31/04/2026", "Laboratory 20261301"]) {
    const result = session({ title, weekStarts });
    assert.equal(result.date, null);
    assert.match(result.notes, /Invalid session date/);
  }
  for (const recordedAt of ["2026-10-05T02:00:00", "2026-02-29T12:00:00Z", "2026-10-05T24:01Z"]) {
    assert.equal(session({ title: "Lecture", recordedAt }).date, null);
  }
});

test("upload dates and item ordinals cannot date or place a session", () => {
  const result = session({
    title: "07 Lecture (uploaded on 2026-08-12)",
    context: "Lecture Recordings / Updated 2026-08-13",
    weekStarts,
  });
  assert.equal(result.date, null);
  assert.equal(result.week, null);
  assert.equal(result.purpose, "Lecture");
  assert.equal(
    session({ title: "Lecture 2026-08-12 (Upload date: 2026-08-13)", weekStarts }).date,
    "2026-08-12",
  );
});

test("recess and dates past the teaching term do not create teaching weeks", () => {
  for (const date of ["2026-08-09", "2026-09-28", "2026-11-16"]) {
    const result = session({ title: `Lecture ${date}`, weekStarts });
    assert.equal(result.date, date);
    assert.equal(result.week, null);
    assert.match(result.notes, /outside teaching weeks/);
  }
  assert.equal(session({ title: "Lecture 2026-11-15", weekStarts }).week, 13);
});

test("explicit instructional weeks can place a review or makeup beyond its calendar slot", () => {
  assert.equal(session({ title: "Week 7 make-up Lecture 2026-09-28", weekStarts }).week, 7);
  assert.equal(session({ title: "Week 13 Final Review 2026-11-18", weekStarts }).week, 13);
  assert.equal(session({ title: "Week 2 makeup Lecture 2026-08-25", weekStarts }).week, 2);
  assert.equal(session({ title: "Week 2 Lecture 2026-08-25", weekStarts }).week, null);
  assert.equal(
    session({
      title: "Untitled 2026-09-28",
      context: "Course Content / Week 7 / Tutorials",
      weekStarts,
    }).week,
    7,
  );
  for (const title of [
    "Week 0 Lecture",
    "Week 14 Lecture",
    "Week 1 / Week 2 Lecture",
    "Weeks 1–2 Lecture",
  ]) {
    assert.equal(session({ title, weekStarts }).week, null);
  }
});

test("missing or malformed offering calendars do not establish weeks", () => {
  const title = "Lecture 2026-08-12";
  for (const calendar of [
    undefined,
    weekStarts.slice(0, -1),
    [...weekStarts].reverse(),
    ["2026-08-11", ...weekStarts.slice(1)],
  ]) {
    assert.equal(session({ title, weekStarts: calendar }).week, null);
  }
  assert.equal(session({ title: "Week 2 Lecture" }).week, 2);
});

test("named purposes and parts come from the title or its gallery context", () => {
  for (const [title, context, purpose] of [
    ["12 Aug 2026", "Lecture Recordings", "Lecture"],
    ["LEC04", "", "Lecture"],
    ["TUT05", "", "Tutorial"],
    ["Review Week 6", "", "Review"],
    ["Studio", "Worked example", "Worked Example"],
    ["Tutorial Part 02", "Lecture Recordings", "Tutorial Part 2"],
    ["Lab 3", "", "Laboratory"],
    ["Revision Session", "", "Revision"],
    ["Lecture Mid-term Exam Review", "", "Midterm Review"],
    ["Review for the final exam (Part 3)", "", "Final Review Part 3"],
    ["Lecture Part 1 / Part 2", "", null],
    ["Recording 3", "", null],
    ["Lecture / Tutorial", "", null],
  ] as const) {
    assert.equal(session({ title, context }).purpose, purpose);
  }
});

test("month-first lecture heading wins over a separate release date", () => {
  const result = session({
    title: "Lecture on August 11, 2026 (Tuesday). Published August 25, 2026",
    weekStarts,
  });
  assert.equal(result.date, "2026-08-11");
  assert.equal(result.week, 1);
});

test("a known week uses its offering Monday only when there is no recording date", () => {
  const input = { weekStarts, title: "Week 8 Lecture" };
  const approximate = session(input);
  assert.equal(approximate.date, "2026-10-05");
  assert.equal(approximate.dateBasis, "teaching-monday");
  assert.match(approximate.notes, /estimated/i);
  const known = session({ ...input, recordedAt: "2026-10-07" });
  assert.equal(known.date, "2026-10-07");
  assert.equal(known.dateBasis, undefined);
  assert.equal(session({ ...input, title: "Lecture", instructionalWeek: 8 }).date, "2026-10-05");
  assert.equal(session({ ...input, title: "Lecture", instructionalWeek: 0 }).date, null);
  assert.equal(session({ ...input, weekStarts: [...weekStarts].reverse() }).date, null);
  assert.equal(session({ ...input, recordedAt: "2026-02-30" }).date, null);
  assert.equal(session({ ...input, title: "Week 8 Lecture 2026-10-05 2026-10-07" }).date, null);
  assert.equal(session({ ...input, title: "Week 7 and Week 8 Lecture" }).date, null);
});
