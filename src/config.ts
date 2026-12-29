import { execFileSync } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { readBounded, sha256 } from "./sync/files.ts";

const path = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .refine((value) => !value.includes("\0"));
export const mediaBudget = z
  .strictObject({
    runCalls: z.int().nonnegative().max(1000),
    runTokens: z.int().nonnegative(),
    weekCalls: z.int().nonnegative().max(1000),
    weekTokens: z.int().nonnegative(),
  })
  .refine((b) => b.runCalls <= b.weekCalls && b.runTokens <= b.weekTokens);
const settings = z.object({
  driveMountPath: path.optional(),
  libraryRoot: path.optional(),
  volumeUUID: z
    .string()
    .regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i)
    .optional(),
  visualReader: z
    .object({
      executable: path.refine((v) => v.startsWith("/")),
      budget: mediaBudget.optional(),
      reviewEffort: z.enum(["low", "medium"]).optional(),
      model: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,63}$/),
    })
    .optional(),
  lectureSources: z
    .strictObject({
      feed: path.refine((p) => p.startsWith("/")),
      modulesRoot: path.refine((p) => p.startsWith("/")),
      siteIds: z
        .array(z.string().regex(/^[a-f0-9]{64}$/))
        .max(1000)
        .refine((ids) => new Set(ids).size === ids.length),
    })
    .optional(),
  academicOS: z.object({ launcher: path, config: path }).optional(),
  profilePath: path.default(".data/chrome-profile"),
  statePath: path.default(".data/state.json"),
  watchdogTimeoutMs: z
    .int()
    .positive()
    .max(30 * 60_000)
    .default(20 * 60_000),
  courses: z
    .array(
      z.object({
        key: z
          .string()
          .trim()
          .min(1)
          .max(128)
          .refine((k) => k.toLowerCase() !== "all"),
        courseId: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/),
        destination: path,
        enabled: z.boolean().default(false),
        module: path.optional(),
        visualLessons: z.boolean().optional(),
        weekStarts: z.array(z.iso.date()).length(13).optional(),
        recordings: z
          .record(
            z.string().regex(/^[a-f0-9]{64}$/),
            z.object({
              date: z.iso.date().optional(),
              week: z.int().min(1).max(13).optional(),
              purpose: z.string().trim().min(1).max(100).optional(),
              screen: z.tuple([z.int(), z.int(), z.int(), z.int()]).optional(),
              nonTeaching: z.literal(true).optional(),
              entryId: z
                .string()
                .regex(/^(?:[01]_[a-z0-9]{6,24}|(?:zoom|sharepoint)-[a-f0-9]{24})$/i)
                .optional(),
              notes: z.string().trim().min(1).max(1000),
            }),
          )
          .optional(),
      }),
    )
    .max(1000),
});

export class Problem extends Error {}

export function missing(error: unknown): null {
  if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
  throw error;
}

async function physical(path: string): Promise<string> {
  const info = await lstat(path).catch(missing);
  if (info) return realpath(path);
  const parent = dirname(path);
  if (parent === path) throw new Problem("Restore the configured filesystem.");
  return resolve(await physical(parent), relative(parent, path));
}

function overlap(a: string, b: string) {
  const x = resolve(a).normalize("NFC").toLowerCase();
  const y = resolve(b).normalize("NFC").toLowerCase();
  return x === y || x.startsWith(y + sep) || y.startsWith(x + sep);
}

function diskInfo(path: string) {
  const plist = execFileSync("/usr/sbin/diskutil", ["info", "-plist", path], {
    timeout: 8000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(
    execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], {
      input: plist,
      encoding: "utf8",
      timeout: 4000,
      stdio: ["pipe", "pipe", "pipe"],
    }),
  );
}

function mounted(path: string | null, uuid: string) {
  try {
    if (process.platform !== "darwin" || !path || path === "/") return false;
    const info = diskInfo(path);
    return (
      info.MountPoint === path &&
      info.VolumeUUID?.toLowerCase() === uuid.toLowerCase() &&
      info.Internal === false &&
      info.Writable === true &&
      (info.APFSPhysicalStores ?? []).every(
        (store: { APFSPhysicalStore: string }) =>
          diskInfo(store.APFSPhysicalStore).Internal === false,
      )
    );
  } catch {
    return false;
  }
}

export async function loadConfig(
  root: string,
  file = process.env.NTULEARN_CONFIG_PATH ?? "config/courses.json",
) {
  const configPath = resolve(root, file);
  const raw = await readBounded(configPath, 1024 * 1024);
  if (!raw)
    throw new Problem(
      "Missing configuration. Copy config/courses.example.json to config/courses.json and set the private paths.",
    );
  const parsed = settings.safeParse(JSON.parse(raw.toString("utf8")));
  if (!parsed.success)
    throw new Problem(
      "Invalid configuration. Check course keys, site IDs, paths, enabled flags and timeout.",
    );
  const input = parsed.data;
  const statePath = resolve(root, input.statePath);
  const directory = await physical(dirname(statePath));
  const profile = resolve(root, input.profilePath);
  const profilePath = await physical(profile);
  if (
    (await lstat(profile).catch(missing))?.isSymbolicLink() ||
    directory === "/" ||
    profilePath === "/" ||
    profilePath === directory ||
    directory.startsWith(profilePath + sep) ||
    overlap(profilePath, statePath)
  ) {
    throw new Problem("Use a separate private Chrome profile without a symlink.");
  }
  const driveMountPath = input.driveMountPath
    ? await physical(resolve(root, input.driveMountPath))
    : null;
  const libraryRoot = input.libraryRoot ? resolve(root, input.libraryRoot) : null;
  if (input.volumeUUID && (!libraryRoot || !mounted(driveMountPath, input.volumeUUID)))
    throw new Problem("Mount the configured external library volume before retrying.");
  if (libraryRoot) {
    const stats = await lstat(libraryRoot).catch(missing);
    if (
      !driveMountPath ||
      driveMountPath === "/" ||
      !libraryRoot.startsWith(driveMountPath + sep) ||
      !stats?.isDirectory() ||
      (await physical(libraryRoot)) !== libraryRoot ||
      stats.dev !== (await lstat(driveMountPath)).dev
    )
      throw new Problem("Restore the private library on its configured mount before retrying.");
  }
  const courses = await Promise.all(
    input.courses.map(async (course) => {
      const destination = await physical(resolve(root, course.destination));
      if (
        libraryRoot &&
        (!destination.startsWith(libraryRoot + sep) ||
          destination !== resolve(root, course.destination))
      )
        throw new Problem("Every site needs its own real folder inside the private library.");
      return {
        ...course,
        destination,
        siteId: sha256(course.courseId),
        destinationSha256: sha256(destination),
      };
    }),
  );
  const reserved = [directory, profilePath, await physical(configPath)];
  const seen = new Set<string>();
  for (const course of courses) {
    const key = "key:" + course.key.toLowerCase();
    if (seen.has(key) || seen.has("id:" + course.siteId))
      throw new Problem("Use one key and one destination per site.");
    seen.add(key);
    seen.add("id:" + course.siteId);
    if (
      course.destination === "/" ||
      reserved.some((other) => overlap(other, course.destination))
    ) {
      throw new Problem(
        "Use separate, non-overlapping course folders outside the configuration, state and profile.",
      );
    }
    reserved.push(course.destination);
  }
  return {
    courses,
    profilePath,
    statePath,
    directory,
    driveMountPath,
    libraryRoot,
    root,
    configPath,
    configDigest: sha256(raw),
    ...(input.lectureSources && { lectureSources: input.lectureSources }),
    academicOS: input.academicOS,
    visualReader: input.visualReader,
    watchdogTimeoutMs: input.watchdogTimeoutMs,
  };
}

export type Config = Awaited<ReturnType<typeof loadConfig>>;
export type VisualReader = NonNullable<Config["visualReader"]>;
export type Site = Config["courses"][number];

export function select(config: Config, key = "all") {
  if (key === "all") return config.courses;
  const site = config.courses.find((course) => course.key.toLowerCase() === key.toLowerCase());
  if (!site) throw new Problem("Unknown site. Check the configured course key.");
  return [site];
}

export async function ready(config: Config, site: Site) {
  const mount = config.driveMountPath;
  if (!mount || mount === "/" || !site.destination.startsWith(mount + sep)) return false;
  const [first] = relative(mount, site.destination).split(sep);
  if (!first || (await physical(site.destination)) !== site.destination) return false;
  const target = await lstat(site.destination).catch(missing);
  if (target && !target.isDirectory()) return false;
  if (config.libraryRoot) {
    if (!target || target.dev !== (await lstat(config.libraryRoot)).dev) return false;
    const marker = await readBounded(join(site.destination, ".ntulearn-site"), 128);
    return marker?.toString("utf8") === site.siteId + "\n";
  }
  return (await lstat(join(mount, first)).catch(missing))?.isDirectory() === true;
}

export async function privateProfile(config: Config) {
  const profile = await lstat(config.profilePath).catch(missing);
  return !!profile?.isDirectory() && (profile.mode & 0o777) === 0o700;
}
