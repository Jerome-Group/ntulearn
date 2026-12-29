import { execFile } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { Problem } from "../config.ts";

const flags = [
  'approval_policy="never"',
  "features.shell_tool=false",
  "features.plugins=false",
  "features.apps=false",
  "features.multi_agent=false",
  "features.hooks=false",
  "features.memories=false",
  'web_search="disabled"',
  "project_doc_max_bytes=0",
];
export const usageSchema = z.object({
  input_tokens: z.int().nonnegative(),
  output_tokens: z.int().nonnegative(),
  cached_input_tokens: z.int().nonnegative().optional(),
  reasoning_output_tokens: z.int().nonnegative().optional(),
  cache_write_input_tokens: z.int().nonnegative().optional(),
});

export async function readScreens(
  executable: string,
  directory: string,
  model: string,
  images: string[],
  input: string,
  schema: unknown,
  effort: "low" | "medium" = "low",
  observe?: (usage: z.infer<typeof usageSchema>) => void,
): Promise<{ value: unknown; elapsedMs: number; usage: z.infer<typeof usageSchema> }> {
  if (!isAbsolute(executable) || !isAbsolute(directory))
    throw new Problem("Visual reader requires absolute executable and scratch paths.");
  if (
    images.length < 1 ||
    images.length > 32 ||
    images.some((p) => !isAbsolute(p) || p.includes(","))
  )
    throw new Problem("Visual reader requires 1–32 local images with absolute, comma-free paths.");

  let issue = "Visual reader unavailable. Check the executable and sign-in, then retry.";
  let root: string | undefined;
  try {
    root = await mkdtemp(join(directory, "reader-"));
    const schemaPath = join(root, "answer.json");
    const home = homedir();
    await writeFile(schemaPath, JSON.stringify(schema), { mode: 0o600 });
    await symlink(join(home, ".codex/auth.json"), join(root, "auth.json"));
    const args = ["exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check"];
    args.push("-s", "read-only", "-m", model, "--output-schema", schemaPath, "--json");
    for (const flag of flags) args.push("-c", flag);
    args.push("-c", 'model_reasoning_effort="' + effort + '"');
    for (const image of images) args.push("-i", image);
    args.push("-");
    const started = performance.now();
    const { output, failed } = await new Promise<{ output: string; failed: boolean }>((resolve) => {
      let inputFailed = false;
      const child = execFile(
        executable,
        args,
        {
          cwd: root,
          env: {
            PATH: process.env.PATH,
            HOME: home,
            LANG: "en_US.UTF-8",
            TMPDIR: root,
            SQLITE_TMPDIR: root,
            XDG_CACHE_HOME: root,
            CODEX_HOME: root,
            CODEX_SQLITE_HOME: root,
          },
          timeout: 420000,
          killSignal: "SIGKILL",
          maxBuffer: 4 * 1024 * 1024,
        },
        (error, stdout) => resolve({ output: stdout, failed: !!error || inputFailed }),
      );
      child.stdin?.on("error", () => {
        inputFailed = true;
      });
      child.stdin?.end(input);
    });
    const elapsedMs = Math.round(performance.now() - started);

    if (!failed) issue = "Incomplete visual reader response. Retry with the same images.";
    const events = output
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const final = events.pop();
    const usage = usageSchema.safeParse(final?.usage);
    if (
      final?.type !== "turn.completed" ||
      !usage.success ||
      events.some((event) => event?.type === "turn.completed")
    )
      throw new Problem(issue);
    observe?.(usage.data);
    if (
      failed ||
      events.shift()?.type !== "thread.started" ||
      events.shift()?.type !== "turn.started"
    )
      throw new Problem(issue);
    const messages: string[] = [];
    for (const event of events) {
      if (!["item.started", "item.updated", "item.completed"].includes(event.type))
        throw new Problem(issue);
      const item = event.item;
      if (item?.type === "reasoning") continue;
      if (item?.type !== "agent_message" || typeof item.text !== "string") throw new Problem(issue);
      if (event.type === "item.completed") messages.push(item.text);
    }
    if (messages.length !== 1) throw new Problem(issue);
    return { value: JSON.parse(messages[0]!), elapsedMs, usage: usage.data };
  } catch {
    throw new Problem(issue);
  } finally {
    if (root)
      await rm(root, { recursive: true, force: true }).catch(() => {
        throw new Problem("Could not remove the visual reader scratch directory.");
      });
  }
}
