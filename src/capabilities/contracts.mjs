import { lstat, readFile, access } from "node:fs/promises";
import { join } from "node:path";
import { capabilityIndex } from "./index.mjs";
import { observation } from "./result.mjs";

const tools = new Map([
  ["test", "node --test"],
  ["lint", "eslint ."],
  ["format", "prettier --write ."],
  ["format:check", "prettier --check ."],
]);

export async function checkContracts(
  root,
  { read = readFile, inspect = lstat, exists = access, index = capabilityIndex() } = {},
) {
  const checks = [];
  const packageJson = JSON.parse(await read(join(root, "package.json"), "utf8"));
  const scripts = Object.keys(packageJson.scripts).sort();
  const indexed = index.commands.map((command) => command.script).sort();
  const routed = indexed.every((name) => {
    const target = tools.get(name) ?? "node src/cli.mjs " + name.replaceAll(":", " ");
    return packageJson.scripts[name] === target;
  });
  checks.push(
    observation(
      "command-index",
      routed && scripts.join("\0") === indexed.join("\0") ? "passed" : "failed",
      "COMMAND_SCRIPT_PARITY",
      "Each npm script must invoke its classified command.",
      "Restore the matching CLI route or update the tool mapping and capability together.",
    ),
  );
  let missing = 0;
  const paths = new Set(
    index.features.flatMap((feature) => [...feature.code, ...feature.verification.tests]),
  );
  for (const path of paths) {
    try {
      await exists(join(root, path));
    } catch {
      missing += 1;
    }
  }
  checks.push(
    observation(
      "feature-routes",
      missing ? "failed" : "passed",
      "FEATURE_ROUTES",
      "Feature code and verification routes must resolve in a clean checkout.",
      missing ? "Repair stale capability routes; do not suppress the verifier." : null,
      { routes: paths.size, missing },
    ),
  );
  const agents = await inspect(join(root, "AGENTS.md")).catch(() => null);
  const hasInstructions = agents?.isFile();
  checks.push(
    observation(
      "agent-instructions",
      hasInstructions ? "passed" : "failed",
      "AGENT_INSTRUCTIONS",
      "AGENTS.md must be a regular file.",
      hasInstructions ? null : "Restore the tracked AGENTS.md file.",
    ),
  );
  return checks;
}
