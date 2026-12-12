import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export function checkChart(skill: string, name: string, steps: [string, string, string][]) {
  const path = new URL("../../.agents/skills/" + skill + "/" + name + ".mmd", import.meta.url);
  const actual = readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((s) => s.trim());
  assert.equal(actual.shift(), "stateDiagram-v2");
  const edges = steps.map(([from, action, to]) => from + " --> " + to + ": " + action);
  assert.deepEqual(actual.sort(), edges.sort(), name + " diverged from the observed transitions");
  console.log(JSON.stringify({ chart: name, edges }));
}
