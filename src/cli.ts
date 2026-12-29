import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { loadConfig, Problem } from "./config.ts";
import { mediaUsage } from "./media/budget.ts";
import { openClient } from "./ntulearn/client.ts";
import { openLoginWindow } from "./ntulearn/session.ts";
import { pull, retryFiling, scheduleSites } from "./pull.ts";
import { Busy, progress, runImport, withProfile } from "./run.ts";
import { health, status } from "./schedule.ts";
import { reason } from "./sync/import.ts";
import { runWeekly, weeklyStatus } from "./weekly.ts";
import { verify } from "./verify.ts";

const usage =
  "Use pull [key|all], status or verify [key|all]. Also available: retry-filing, login, discover, health, sync [key|all], schedule-sites key[,key]|off and watchdog, weekly, watchdog-due or weekly-due.";

async function main([command, key, ...other]: string[]) {
  if (
    !command ||
    ![
      "health",
      "status",
      "login",
      "discover",
      "watchdog",
      "watchdog-due",
      "weekly",
      "weekly-due",
      "schedule-sites",
      "pull",
      "retry-filing",
      "sync",
      "verify",
    ].includes(command) ||
    other.length ||
    (key !== undefined &&
      (key === "" || !["sync", "verify", "pull", "schedule-sites"].includes(command)))
  ) {
    throw new Problem(usage);
  }
  const config = await loadConfig(fileURLToPath(new URL("..", import.meta.url)));
  switch (command) {
    case "health":
      return health(config);
    case "status":
      return {
        ...(await status(config)),
        ...(config.libraryRoot && {
          manual: await progress(config),
          mediaUsage: await mediaUsage(config).catch(() => ({ status: "invalid" })),
          weekly: await weeklyStatus(config).catch(() => ({ status: "invalid" })),
        }),
      };
    case "schedule-sites":
      if (!key) throw new Problem(usage);
      return scheduleSites(config, key);
    case "retry-filing":
      return retryFiling(config);
    case "pull":
      return pull(config, key);
    case "verify":
      return verify(config, key);
    case "sync":
      if (config.libraryRoot)
        throw new Problem("Use pull with a course key or all to include recordings and filing.");
      return runImport(config, false, key);
    case "weekly":
    case "weekly-due":
      return runWeekly(config, command === "weekly-due");
    case "watchdog-due":
    case "watchdog": {
      const deadline = setTimeout(() => {
        process.stderr.write(
          "Watchdog could not settle. Inspect Chrome and the interrupted attempt before retrying.\n",
        );
        process.exit(1);
      }, config.watchdogTimeoutMs + 5000);
      try {
        return await runImport(config, true, "all", false, command === "watchdog-due");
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
          const result = await client.listMemberships();
          return { ok: result.issues.length === 0, ...result };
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
