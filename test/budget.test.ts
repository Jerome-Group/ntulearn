import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { budgetWeek, mediaUsage, meteredReader } from "../src/media/budget.ts";
import { sha256 } from "../src/sync/files.ts";

test("Singapore usage groups by Monday, independently of the Saturday media slot", () => {
  assert.equal(budgetWeek(new Date("2026-12-06T15:59:59Z")), "2026-11-30");
  assert.equal(budgetWeek(new Date("2026-12-06T16:00:00Z")), "2026-12-07");
});

test("each reader attempt is logged before launch and malformed ledgers fail closed", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "media-budget-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const budget = { runCalls: 2, runTokens: 120000, weekCalls: 3, weekTokens: 140000 };
  const config = { directory, visualReader: { model: "fixture", executable: "/ignored", budget } };
  const before = new Date("2026-12-06T15:59:00Z");
  const reader = (scope: "manual" | "weekly", now = before) =>
    meteredReader(config, scope, randomUUID(), () => now)!;
  const key = sha256("batch1");
  await reader("weekly").reserve(key, "medium", 3);
  const path = join(directory, "media-usage", "2026-11-30.json");
  const legacy = JSON.parse(await readFile(path, "utf8"));
  legacy.limits = budget;
  legacy.attempts[0].reservedTokens = 60000;
  legacy.summary.reservedTokens = 60000;
  legacy.attemptsSha256 = sha256(JSON.stringify(legacy.attempts));
  await writeFile(path, JSON.stringify(legacy));
  assert.equal((await mediaUsage(config, before))?.limits, null);
  const second = await reader("weekly").reserve(key, "low", 3);
  second.observe({
    input_tokens: 10000,
    output_tokens: 2000,
    cached_input_tokens: 1900,
    reasoning_output_tokens: 200,
  });
  await second.finish(true);
  await reader("weekly").reserve(sha256("more"), "low", 2);
  const manual = await reader("manual").reserve(sha256("manual"), "low", 4);
  manual.observe({ input_tokens: 800, output_tokens: 20 });
  await manual.finish(false);
  await reader("manual").reserve(sha256("overflow"), "low", 1);
  const used = await mediaUsage(config, before);
  assert.equal(used?.calls, 5);
  assert.equal(JSON.parse(await readFile(path, "utf8")).limits, null);
  assert.equal(used?.unknown, 3);
  assert.equal(used?.reservedTokens, 60000);
  assert.equal(used?.retries, 1);
  assert.equal(used?.failures, 1);
  assert.equal(used?.input, 10800);
  assert.equal(used?.output, 2020);
  assert.equal(used?.cachedInput, null);
  assert.equal(used?.reasoning, null);
  const after = new Date("2026-12-06T16:00:00Z");
  assert.equal((await mediaUsage(config, after))?.calls, 0);
  await reader("weekly", after).reserve(key, "low", 1);
  assert.equal((await mediaUsage(config, after))?.retries, 1);
  assert.equal((await mediaUsage(config, after))?.calls, 1);
  await writeFile(join(directory, "media-usage", "2026-12-07.json"), "{}");
  await assert.rejects(reader("weekly", after).reserve(key, "low", 1), /usage ledger/);
});

test("recording another call can exceed the old token, entry and byte ceilings", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "media-tokens-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const budget = { runCalls: 0, runTokens: 0, weekCalls: 0, weekTokens: 0 };
  const config = { directory, visualReader: { model: "fixture", executable: "/ignored", budget } };
  const now = new Date("2026-12-06T14:00:00Z");
  const reader = meteredReader(config, "weekly", randomUUID(), () => now)!;
  await reader.reserve(sha256("prior"), "low", 1);
  const path = join(directory, "media-usage", "2026-11-30.json");
  const history = JSON.parse(await readFile(path, "utf8"));
  history.attempts = Array(8000).fill(history.attempts[0]);
  history.attemptsSha256 = sha256(JSON.stringify(history.attempts));
  history.summary.calls = history.summary.unknown = history.attempts.length;
  const bytes = JSON.stringify(history);
  assert(Buffer.byteLength(bytes) > 2 * 1024 * 1024);
  await writeFile(path, bytes);
  const next = await reader.reserve(sha256("next"), "low", 1);
  next.observe({ input_tokens: 650000, output_tokens: 1000 });
  await next.finish(true);
  const usage = await mediaUsage(config, now);
  assert.equal(usage?.calls, 8001);
  assert.equal(usage?.input, 650000);
  assert.equal(usage?.limits, null);
});
