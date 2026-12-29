import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { budgetWeek, mediaUsage, meteredReader } from "../src/media/budget.ts";
import { sha256 } from "../src/sync/files.ts";

test("Singapore spending resets on Monday, independently of the Saturday media slot", () => {
  assert.equal(budgetWeek(new Date("2026-12-06T15:59:59Z")), "2026-11-30");
  assert.equal(budgetWeek(new Date("2026-12-06T16:00:00Z")), "2026-12-07");
});

test("each reader attempt reserves before launch and an interruption cannot erase its cost", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "media-budget-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const budget = { runCalls: 2, runTokens: 120000, weekCalls: 3, weekTokens: 140000 };
  const config = { directory, visualReader: { model: "fixture", executable: "/ignored", budget } };
  const before = new Date("2026-12-06T15:59:00Z");
  const reader = (scope: "manual" | "weekly", now = before) =>
    meteredReader(config, scope, randomUUID(), () => now)!;
  const key = sha256("batch1");
  await reader("weekly").reserve(key, "medium", 3);
  const second = await reader("weekly").reserve(key, "low", 3);
  second.observe({
    input_tokens: 10000,
    output_tokens: 2000,
    cached_input_tokens: 1900,
    reasoning_output_tokens: 200,
  });
  await second.finish(true);
  await assert.rejects(reader("weekly").reserve(sha256("more"), "low", 2), /run budget/);
  const manual = await reader("manual").reserve(sha256("manual"), "low", 4);
  manual.observe({ input_tokens: 800, output_tokens: 20 });
  await manual.finish(false);
  await assert.rejects(reader("manual").reserve(sha256("overflow"), "low", 1), /weekly budget/);
  const used = await mediaUsage(config, before);
  assert.equal(used?.calls, 3);
  assert.equal(used?.unknown, 1);
  assert.equal(used?.reservedTokens, 60000);
  assert.equal(used?.retries, 1);
  assert.equal(used?.failures, 1);
  assert.equal(used?.input, 10800);
  assert.equal(used?.output, 2020);
  assert.equal(used?.cachedInput, null);
  assert.equal(used?.reasoning, null);
  const after = new Date("2026-12-06T16:00:00Z");
  assert.equal((await mediaUsage(config, after))?.calls, 0);
  await assert.rejects(reader("weekly", after).reserve(key, "low", 1), /run budget/);
  await reader("manual", after).reserve(key, "low", 1);
  assert.equal((await mediaUsage(config, after))?.retries, 1);
  assert.equal((await mediaUsage(config, after))?.calls, 1);
  await writeFile(join(directory, "media-usage", "2026-12-07.json"), "{}");
  await assert.rejects(reader("weekly", after).reserve(key, "low", 1), /usage ledger/);
});

test("token reservation can defer an otherwise allowed call", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "media-tokens-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const budget = { runCalls: 2, runTokens: 60000, weekCalls: 3, weekTokens: 60000 };
  const config = { directory, visualReader: { model: "fixture", executable: "/ignored", budget } };
  const read = (scope: "manual" | "weekly") => meteredReader(config, scope, randomUUID())!;
  const prior = await read("manual").reserve(sha256("prior"), "low", 1);
  prior.observe({ input_tokens: 5, output_tokens: 3 });
  await prior.finish(true);
  await assert.rejects(read("weekly").reserve(sha256("next"), "low", 1), /weekly budget/);
  assert.equal((await mediaUsage(config))?.calls, 1);
});
