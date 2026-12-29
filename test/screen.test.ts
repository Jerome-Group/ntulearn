import test from "node:test";
import assert from "node:assert/strict";
import { scanScreens } from "../src/media/screen.ts";

function selectFrames(frames: Buffer[], step: number) {
  const scan = scanScreens(step);
  for (const b of frames) scan.push(b);
  return scan.finish().times;
}

test("keep the work before the page turns and skip the intervening blackout", () => {
  const page = Buffer.alloc(160 * 90, 245);
  const start = Buffer.from(page);
  start.fill(30, 1000, 1450);
  const end = Buffer.from(start);
  end.fill(30, 5900, 6700);
  const second = Buffer.from(page);
  second.fill(30, 3000, 4000);
  const frames = [start, start, end, end, Buffer.alloc(page.length), second, second, second];
  assert.deepEqual(selectFrames(frames, 3), [10.5, 22.5]);
  assert.deepEqual(selectFrames([Buffer.alloc(page.length), Buffer.alloc(page.length)], 3), []);
});
test("preserve the only moment of a short demonstration", () => {
  const paper = Buffer.alloc(160 * 90, 230);
  paper.fill(12, 1600, 2200);
  assert.deepEqual(selectFrames([paper], 1), [0.5]);
});

test("report long blank intervals even if the whiteboard returns later", () => {
  const black = Buffer.alloc(160 * 90),
    page = Buffer.alloc(160 * 90, 250).fill(24, 800, 1800);
  const input = [
    ...Array<Buffer>(40).fill(black),
    page,
    page,
    black,
    page,
    ...Array<Buffer>(50).fill(black),
  ];
  const scan = scanScreens(3);
  for (const frame of input) scan.push(frame);
  const { blank, times } = scan.finish();
  assert.deepEqual(blank, [
    [0, 120],
    [132, 282],
  ]);
  assert(times.length > 0);
});

test("consolidate accumulating ink, preserve a short erasure and bound time between views", () => {
  const sheet = Buffer.alloc(160 * 90, 235).fill(30, 0, 100);
  const added = Buffer.from(sheet).fill(50, 100, 155);
  const changed = Buffer.from(sheet).fill(50, 300, 355);
  const scan = scanScreens(3);
  for (const page of [sheet, added, changed]) {
    for (let i = 0; i < 31; i++) scan.push(page);
  }
  assert.deepEqual(scan.finish().times, [184.5, 277.5]);
});
