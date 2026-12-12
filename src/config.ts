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
const settings = z.object({
  driveMountPath: path.optional(),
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
        enabled: z.boolean().default(true),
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
  const courses = await Promise.all(
    input.courses.map(async (course) => {
      const destination = await physical(resolve(root, course.destination));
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
    watchdogTimeoutMs: input.watchdogTimeoutMs,
  };
}

export type Config = Awaited<ReturnType<typeof loadConfig>>;
export type Site = Config["courses"][number];

export function select(config: Config, key = "all") {
  if (key === "all") return config.courses.filter((course) => course.enabled);
  const site = config.courses.find((course) => course.key.toLowerCase() === key.toLowerCase());
  if (!site?.enabled)
    throw new Problem("Unknown or excluded site. Check the configured course key.");
  return [site];
}

export async function ready(config: Config, site: Site) {
  const mount = config.driveMountPath;
  if (!mount || mount === "/" || !site.destination.startsWith(mount + sep)) return false;
  const [first] = relative(mount, site.destination).split(sep);
  if (!first || (await physical(site.destination)) !== site.destination) return false;
  const target = await lstat(site.destination).catch(missing);
  if (target && !target.isDirectory()) return false;
  return (await lstat(join(mount, first)).catch(missing))?.isDirectory() === true;
}

export async function privateProfile(config: Config) {
  const profile = await lstat(config.profilePath).catch(missing);
  return !!profile?.isDirectory() && (profile.mode & 0o777) === 0o700;
}
