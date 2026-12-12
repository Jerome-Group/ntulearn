import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { loadConfig, Problem } from "./config.ts";
import { openClient } from "./ntulearn/client.ts";
import { openLoginWindow } from "./ntulearn/session.ts";
import { Busy, runImport, withProfile } from "./run.ts";
import { health, status } from "./schedule.ts";
import { reason } from "./sync/import.ts";
import { verify } from "./verify.ts";

const usage =
  "Use npm run login, discover, health, status, watchdog, sync or verify. Only sync and verify accept a course key or all.";

async function main([command, key, ...other]: string[]) {
  if (
    !command ||
    !["health", "status", "login", "discover", "watchdog", "sync", "verify"].includes(command) ||
    other.length ||
    (key !== undefined && (key === "" || !["sync", "verify"].includes(command)))
  ) {
    throw new Problem(usage);
  }
  const config = await loadConfig(fileURLToPath(new URL("..", import.meta.url)));
  switch (command) {
    case "health":
      return health(config);
    case "status":
      return status(config);
    case "verify":
      return verify(config, key);
    case "sync":
      return runImport(config, false, key);
    case "watchdog": {
      const deadline = setTimeout(() => {
        process.stderr.write(
          "Watchdog could not settle. Inspect Chrome and the interrupted attempt before retrying.\n",
        );
        process.exit(1);
      }, config.watchdogTimeoutMs + 5000);
      try {
        return await runImport(config, true);
      } finally {
        clearTimeout(deadline);
      }
    }
    case "login":
      return withProfile(config, async () => {
        const window = await openLoginWindow(config.profilePath);
        const prompt = createInterface({ input: process.stdin, output: process.stderr });
        try {
          await prompt.question("Complete sign-in in Chrome. Press Enter when Courses appears. ");
          return { ok: true, session: "unchecked" };
        } finally {
          prompt.close();
          await window.close();
        }
      });
    case "discover":
      return withProfile(config, async () => {
        const client = await openClient(config.profilePath);
        try {
          return { ok: true, courses: await client.listCourses() };
        } finally {
          await client.close();
        }
      });
    default:
      throw new Problem(usage);
  }
}

try {
  const result = await main(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result) + "\n");
  process.exitCode = result.ok ? 0 : 1;
} catch (error) {
  const busy = error instanceof Busy;
  process.stderr.write(
    JSON.stringify({ ok: false, status: busy ? "skipped" : "failed", issue: reason(error) }) + "\n",
  );
  process.exitCode = busy ? 75 : 1;
}
