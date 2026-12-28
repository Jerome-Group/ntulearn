import { z } from "zod";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { type Config, loadConfig, missing, Problem, ready, select } from "./config.ts";
import { common, readReceipt } from "./evidence.ts";
import { verify } from "./verify.ts";
import { libraryIndex } from "./media/index.ts";
import { openClient } from "./ntulearn/client.ts";
import { locked, progress, runImport, withProfile } from "./run.ts";
import { inside, publish, readBounded, sha256, writeAtomic } from "./sync/files.ts";
import { reason } from "./sync/import.ts";

async function original(config: Config) {
  const raw = await readBounded(config.configPath, 1024 * 1024);
  if (!raw || sha256(raw) !== config.configDigest)
    throw new Problem(
      "Configuration changed during import. Run again to include the latest bindings.",
    );
  return JSON.parse(raw.toString("utf8"));
}

export async function scheduleSites(config: Config, selection: string) {
  if (!config.libraryRoot)
    throw new Problem("Pin the private library before configuring a roster.");
  const keys = new Set<string>();
  for (const name of selection === "off" ? [] : selection.split(",")) {
    if (!name || ["all", "off"].includes(name.toLowerCase()))
      throw new Problem("List individual site keys or use off.");
    const site = select(config, name)[0]!;
    if (keys.has(site.key) || !site.module || !(await ready(config, site)))
      throw new Problem("Use distinct site keys with a module and a verified folder.");
    keys.add(site.key);
  }
  return locked(config.libraryRoot, () =>
    withProfile(config, async () => {
      const raw = await original(config);
      for (const site of raw.courses) site.enabled = keys.has(site.key.trim());
      const data = JSON.stringify(raw, null, 2) + "\n";
      if (Buffer.byteLength(data) > 1024 * 1024)
        throw new Problem("The updated roster is too large.");
      await writeAtomic(config.configPath, data);
      const loaded = await loadConfig(config.root, config.configPath);
      if (loaded.configDigest !== sha256(data))
        throw new Problem("Roster changed during readback.");
      return {
        ok: true,
        enabled: loaded.courses.filter((site) => site.enabled).map((site) => site.key),
        schedulePath: join(config.directory, "latest.json"),
        job: "unchanged",
      };
    }),
  );
}

export async function addSites(config: Config, items: { id: string; displayId?: string }[]) {
  const root = config.libraryRoot;
  if (!root) throw new Problem("Set a private libraryRoot for discovery and media.");
  const known = new Set(config.courses.map((site) => site.courseId));
  const keys = new Set(config.courses.map((site) => site.key.toLowerCase()));
  const raw = await original(config);
  const newSites = [];
  for (const { id, displayId } of items) {
    if (!/^[a-zA-Z0-9_-]{1,256}$/.test(id))
      throw new Problem("Unsupported course identifier. Check the membership list.");
    if (known.has(id)) continue;
    known.add(id);
    const digest = sha256(id);
    const name =
      displayId
        ?.replace(/[^A-Za-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 54) || "Course";
    const key =
      keys.has(name.toLowerCase()) || ["all", "off"].includes(name.toLowerCase())
        ? name + "-" + digest.slice(0, 12)
        : name;
    if (keys.has(key.toLowerCase()))
      throw new Problem("New site key collision. Supply an independent key.");
    keys.add(key.toLowerCase());
    const destination = await inside(root, join("Unassigned", key + " " + digest.slice(0, 16)));
    newSites.push({ key, courseId: id, destination, enabled: false });
  }
  if (!newSites.length) return config;
  if (raw.courses.length + newSites.length > 1000)
    throw new Problem("Check the number of discovered sites.");
  raw.courses.push(...newSites);
  const updated = JSON.stringify(raw, null, 2) + "\n";
  if (Buffer.byteLength(updated) > 1024 * 1024)
    throw new Problem("The updated site list is too large.");
  for (const site of newSites) {
    const pin = sha256(site.courseId) + "\n";
    const marker = await inside(site.destination, ".ntulearn-site");
    await mkdir(dirname(site.destination), { recursive: true, mode: 0o700 });
    try {
      await mkdir(site.destination, { mode: 0o700 });
      await publish(marker, pin);
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "EEXIST") ||
        (await readBounded(marker, 128))?.toString() !== pin
      )
        throw new Problem("Unassigned site folder is occupied. Verify its original binding.");
    }
  }
  await original(config);
  await writeAtomic(config.configPath, updated);
  return loadConfig(config.root, config.configPath);
}

async function discover(config: Config) {
  return withProfile(config, async () => {
    const client = await openClient(config.profilePath);
    try {
      const { courses, issues } = await client.listMemberships();
      return { config: await addSites(config, courses), count: courses.length, issues };
    } finally {
      await client.close();
    }
  });
}

type FilingSite = { key: string; siteId: string; finishedAt: string };

export function filingEvidence(input: unknown, code: number, expected: FilingSite[]) {
  const receipt = z
    .object({
      mode: z.literal("manual"),
      preview: z.literal(false),
      gaps: z.array(z.string()),
      imports: z.object({
        sites: z.array(
          z.object({
            key: z.string().optional(),
            siteId: z.string().optional(),
            status: z.string(),
            finishedAt: z.string().nullish(),
          }),
        ),
      }),
    })
    .parse(input);
  for (const site of expected) {
    const rows = receipt.imports.sites.filter((r) => r.key === site.key);
    const row = rows[0];
    if (rows.length !== 1 || !row || row.siteId !== site.siteId)
      throw new Problem("Filing report missing the selected course identity.");
    if (
      (code === 0 && row.status !== "verified") ||
      ((row.finishedAt || row.status === "verified" || row.status === "partial") &&
        row.finishedAt !== site.finishedAt)
    )
      throw new Problem("Filing report does not cover the current course receipt.");
  }
  if ((code !== 0 && code !== 2) || (code === 0) !== (receipt.gaps.length === 0))
    throw new Problem("Academic OS exit and filing report disagree.");
  return code === 0 ? "complete" : "gaps";
}

async function file(config: Config, key: string, attemptId: string | null, invalid?: Set<string>) {
  const command = config.academicOS;
  if (!command) return { status: "standalone" };
  const mapped = select(config, key).filter((s) => s.module);
  if (!mapped.length) return { status: "private" };
  const current: FilingSite[] = [],
    skipped = [];
  for (const site of mapped) {
    if (invalid?.has(site.key)) {
      skipped.push(site.key);
      continue;
    }
    const receipt = await ready(config, site)
      .then((available) => (available ? readReceipt(site, new Date().toISOString()) : null))
      .catch(() => null);
    const value = receipt?.value;
    if (value?.schemaVersion === 2 && value.attemptId === attemptId && value.finishedAt)
      current.push({ key: site.key, siteId: site.siteId, finishedAt: value.finishedAt });
    else skipped.push(site.key);
  }
  if (!current.length)
    throw new Problem("No current filing receipt. Resolve the site and repeat the pull.");
  if (!skipped.length) return invokeFiling(config, command, current, key === "all");
  const sites = [];
  for (const site of current) {
    const result = await invokeFiling(config, command, [site], false).catch(filingFailure);
    sites.push({ key: site.key, ...result });
  }
  return { status: "gaps", skipped, sites };
}

function filingFailure(error: unknown) {
  return {
    status: "failed",
    issue: error instanceof Problem ? reason(error) : "Check the installed Academic OS command.",
  };
}

async function invokeFiling(
  config: Config,
  command: NonNullable<Config["academicOS"]>,
  sites: FilingSite[],
  all: boolean,
) {
  await original(config);
  if (!isAbsolute(command.launcher) || !isAbsolute(command.config))
    throw new Problem("Use absolute Academic OS launcher and configuration paths.");
  const args = ["imports", "file", "--config", command.config];
  if (!all) args.push("--site", sites[0]!.key);
  args.push("--json");
  const name = await inside(
    config.directory,
    all ? "Last filing.json" : "Last filing " + sites[0]!.siteId + ".json",
  );
  const temp = join(config.directory, ".filing-" + randomUUID());
  const fd = await open(temp, "wx", 0o600);
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      spawn(command.launcher, args, { stdio: ["ignore", fd.fd, "inherit"] })
        .on("error", reject)
        .on("close", resolve);
    });
    if (code !== 0 && code !== 2)
      throw new Problem(
        "Academic OS filing failed. Check the installed launcher and run ntulearn retry-filing.",
      );
    const data = await readBounded(temp, 32 * 1024 * 1024);
    if (!data) throw new Problem("Academic OS returned no filing report.");
    const status = filingEvidence(JSON.parse(data.toString("utf8")), code, sites);
    await rename(temp, name);
    return { status, report: name };
  } finally {
    await fd.close();
    await unlink(temp).catch(missing);
  }
}

function importOutcome(
  acquisition: string,
  discoveryIssues: unknown[],
  indexed: boolean,
  filing: string,
) {
  const ok =
    acquisition === "complete" &&
    !discoveryIssues.length &&
    indexed &&
    ["standalone", "complete", "private"].includes(filing);
  return { ok, status: !ok && acquisition === "complete" ? "partial" : acquisition };
}

export async function retryFiling(config: Config) {
  if (!config.libraryRoot || !config.academicOS)
    throw new Problem("Configure Academic OS before a manual pull.");
  return locked(config.libraryRoot, async () => {
    const last = await progress(config);
    if (
      !last?.filing ||
      !last.finishedAt ||
      !Array.isArray(last.results) ||
      !Array.isArray(last.discoveryIssues) ||
      typeof last.key !== "string" ||
      !common.attemptId.safeParse(last.attemptId).success ||
      !["complete", "partial", "failed"].includes(last.acquisition)
    )
      throw new Problem("No finished manual pull with the current configuration. Repeat the pull.");
    const audit = await verify(config, last.key, last);
    const invalid = new Set(
      audit.sites.filter((site) => site.status === "invalid").map((site) => site.key),
    );
    if (last.acquisition === "complete" && !audit.ok)
      throw new Problem("Check ntulearn verify and restore damaged files before filing.");
    const filing = await file(config, last.key, last.attemptId, invalid).catch(filingFailure);
    const { ok, status } = importOutcome(
      last.acquisition,
      last.discoveryIssues,
      !!last.index?.path,
      filing.status,
    );
    const report = { ...last, filing, ok, status, retriedAt: new Date().toISOString() };
    await writeAtomic(
      await inside(config.directory, "Manual import.json"),
      JSON.stringify(report) + "\n",
    );
    return { ok, status, attemptId: last.attemptId, acquisition: last.acquisition, filing };
  });
}

export async function pull(initial: Config, key = "all") {
  if (!initial.libraryRoot)
    throw new Problem("Configure the private library and pin the existing sites first.");
  return locked(initial.libraryRoot, async () => {
    const discovery =
      key === "all" ? await discover(initial) : { config: initial, count: null, issues: [] };
    const config = discovery.config;
    select(config, key);
    await mkdir(config.directory, { recursive: true, mode: 0o700 });
    const started = performance.now();
    const result = await runImport(config, false, key, true);
    const acquired = performance.now();
    const filing =
      result.status === "skipped"
        ? { status: "skipped" }
        : await file(config, key, result.attemptId).catch(filingFailure);
    const filed = performance.now();
    const index =
      result.status === "skipped"
        ? null
        : await libraryIndex(config)
            .then((path) => ({ path }))
            .catch((error) => ({
              issue:
                error instanceof Problem
                  ? reason(error)
                  : "Check access to the private recordings index.",
            }));
    const report = {
      ...result,
      acquisition: result.status,
      elapsedMs: {
        acquisition: Math.round(acquired - started),
        filing: Math.round(filed - acquired),
        index: Math.round(performance.now() - filed),
      },
      ...importOutcome(result.status, discovery.issues, !!index && "path" in index, filing.status),
      memberships: discovery.count,
      discoveryIssues: discovery.issues,
      filing,
      index,
    };
    if (result.status !== "skipped")
      await writeAtomic(
        await inside(config.directory, "Manual import.json"),
        JSON.stringify({
          ...report,
          config: config.configDigest,
          key,
          current: null,
          finishedAt: new Date().toISOString(),
        }) + "\n",
      );
    return report;
  });
}
