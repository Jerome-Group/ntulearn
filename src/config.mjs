import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";

const CONFIG_PATH = "config/courses.json";
const EXAMPLE_PATH = "config/courses.example.json";
const DEFAULT_PROFILE_PATH = ".data/chrome-profile";
const DEFAULT_STATE_PATH = ".data/state.json";
export const DEFAULT_WATCHDOG_TIMEOUT_MS = 20 * 60 * 1000;
const REQUIRED_FIELDS = ["key", "courseId", "destination"];
const ALL = "all";
const OWN_FOLDER = "Give each NTULearn site its own folder.";

export async function loadConfig(root, configPath = CONFIG_PATH) {
  const raw = await readFile(resolve(root, configPath), "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    throw new Error(`No ${configPath}. Copy ${EXAMPLE_PATH} to it and edit it.`, {
      cause: error,
    });
  });

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${configPath} is not valid JSON: ${error.message}`, { cause: error });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error(
      `${configPath} must contain a JSON object. Copy ${EXAMPLE_PATH} to it and edit it.`,
    );

  const driveMountPath = readDriveMountPath(parsed.driveMountPath, root);
  const courses = await readCourses(parsed.courses ?? [], root);

  return {
    profilePath: resolve(root, parsed.profilePath ?? DEFAULT_PROFILE_PATH),
    statePath: resolve(root, parsed.statePath ?? DEFAULT_STATE_PATH),
    driveMountPath,
    watchdogTimeoutMs: readWatchdogTimeout(parsed.watchdogTimeoutMs),
    courses,
  };
}

export function selectCourses(courses, key) {
  if (!key || key === ALL) return courses;
  const selected = courses.filter((course) => course.key.toLowerCase() === key.toLowerCase());
  if (!selected.length) throw new Error(`Unknown course: ${key}`);
  return selected;
}

async function readCourses(courses, root) {
  const keys = new Set();
  const claimed = new Map();
  const physical = new Map();
  const configured = [];

  for (const course of courses) {
    const missing = REQUIRED_FIELDS.filter((field) => !course[field]);
    if (missing.length) throw new Error(`A course in ${CONFIG_PATH} has no ${missing.join(", ")}.`);

    const key = course.key.toLowerCase();
    if (keys.has(key)) throw new Error(`Duplicate course key: ${course.key}`);
    keys.add(key);

    const destination = resolve(root, course.destination);
    claim(claimed, course.key, destination);
    claim(physical, course.key, await physicalDestination(destination));

    const configuredCourse = { ...course, destination };
    delete configuredCourse.mediaMode;
    configured.push(configuredCourse);
  }
  return configured;
}

async function physicalDestination(destination) {
  try {
    let ancestor = destination;
    while (true) {
      const info = await lstat(ancestor).catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (info) {
        const actual = await realpath(ancestor);
        return resolve(actual, relative(ancestor, destination));
      }
      const parent = dirname(ancestor);
      if (parent === ancestor) throw new Error("No accessible filesystem.");
      ancestor = parent;
    }
  } catch (error) {
    const failure = new Error(
      "A course destination cannot be resolved. Restore its mounted folder or repair the configured directory or alias before syncing.",
      { cause: error },
    );
    failure.code = error.code;
    throw failure;
  }
}

function readDriveMountPath(path, root) {
  if (path == null) return null;
  if (typeof path !== "string" || !path) {
    throw new Error(
      `driveMountPath in ${CONFIG_PATH} must be a non-empty path. Set it to the mounted Google Drive path.`,
    );
  }
  return resolve(root, path);
}

function readWatchdogTimeout(timeout) {
  const value = timeout ?? DEFAULT_WATCHDOG_TIMEOUT_MS;
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(
      `watchdogTimeoutMs in ${CONFIG_PATH} must be a positive integer. Set it in milliseconds.`,
    );
  }
  return value;
}

function claim(claimed, key, destination) {
  const folder = destination.toLowerCase();
  for (const [taken, claim] of claimed) {
    if (taken === folder) {
      throw new Error(
        `Courses ${claim.key} and ${key} share a destination: ${destination}. ${OWN_FOLDER}`,
      );
    }
    if (containsConfiguredFolder(folder, taken))
      throw nestingError(claim.key, claim.path, key, destination);
    if (containsConfiguredFolder(taken, folder))
      throw nestingError(key, destination, claim.key, claim.path);
  }
  claimed.set(folder, { key, path: destination });
}

function nestingError(inner, innerPath, outer, outerPath) {
  return new Error(
    `Course ${inner}'s destination ${innerPath} is inside course ${outer}'s ${outerPath}. ${OWN_FOLDER}`,
  );
}

function containsConfiguredFolder(folder, other) {
  return other.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}
