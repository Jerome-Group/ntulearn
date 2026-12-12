import { Buffer } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { link, lstat, open, rename, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";

export function sha256(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

function hasCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

async function entry(path: string): Promise<BigIntStats | null> {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  }
}

export async function inside(root: string, relativePath: string): Promise<string> {
  const parts = relativePath.split("/");
  if (
    isAbsolute(relativePath) ||
    /[\\\0]/.test(relativePath) ||
    parts.some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error("Use a slash-separated relative path inside the destination.");
  }

  let path = resolve(root);
  for (const [index, part] of parts.entries()) {
    path = join(path, part);
    const info = await entry(path);
    if (info === null) return join(path, ...parts.slice(index + 1));
    if (info.isSymbolicLink() || (index < parts.length - 1 && !info.isDirectory())) {
      throw new Error("Destination has a symlink or a non-directory ancestor.");
    }
  }
  return path;
}

function conflict() {
  return Object.assign(new Error("Destination is occupied. Existing contents were preserved."), {
    code: "SYNC_FILE_CONFLICT",
  });
}

function changed() {
  return Object.assign(new Error("File changed during inspection."), { code: "UNSTABLE_FILE" });
}

function sameInode(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

async function readStable<T>(
  path: string,
  read: (file: FileHandle, size: number) => Promise<T>,
): Promise<T | null> {
  const initial = await entry(path);
  if (initial === null) return null;
  if (!initial.isFile()) throw conflict();

  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || !sameInode(initial, before)) throw changed();
    const size = Number(before.size);
    if (!Number.isSafeInteger(size)) throw new Error("File size cannot be represented exactly.");
    const result = await read(file, size);
    const after = await entry(path);
    if (
      after === null ||
      !sameInode(before, after) ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    ) {
      throw changed();
    }
    return result;
  } finally {
    await file.close();
  }
}

async function readExactly(file: FileHandle, buffer: Buffer, offset: number): Promise<void> {
  let total = 0;
  while (total < buffer.length) {
    const { bytesRead } = await file.read(buffer, total, buffer.length - total, offset + total);
    if (bytesRead === 0) throw changed();
    total += bytesRead;
  }
}

async function readChunks(
  file: FileHandle,
  size: number,
  visit: (chunk: Buffer, offset: number) => void | boolean,
): Promise<boolean> {
  const buffer = Buffer.allocUnsafe(Math.min(size, 64 * 1024));
  for (let offset = 0; offset < size; offset += buffer.length) {
    const chunk = buffer.subarray(0, Math.min(buffer.length, size - offset));
    await readExactly(file, chunk, offset);
    if (visit(chunk, offset) === false) return false;
  }
  return true;
}

export function inspectFile(path: string): Promise<{ bytes: number; sha256: string } | null> {
  return readStable(path, async (file, size) => {
    const hash = createHash("sha256");
    await readChunks(file, size, (chunk) => {
      hash.update(chunk);
    });
    return { bytes: size, sha256: hash.digest("hex") };
  });
}

export function readBounded(path: string, maxBytes: number): Promise<Buffer | null> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    return Promise.reject(new RangeError("File read limit must be a nonnegative safe integer."));
  }
  return readStable(path, async (file, size) => {
    if (size > maxBytes) throw new RangeError("File exceeds the read limit.");
    const body = Buffer.allocUnsafe(size);
    await readExactly(file, body, 0);
    return body;
  });
}

async function sameContents(path: string, body: Buffer): Promise<boolean | null> {
  const compareStableBytes = () =>
    readStable(path, async (file, size) =>
      size === body.length
        ? readChunks(file, size, (chunk, offset) =>
            chunk.equals(body.subarray(offset, offset + chunk.length)),
          )
        : false,
    );

  try {
    return await compareStableBytes();
  } catch (error) {
    if (!hasCode(error, "UNSTABLE_FILE")) throw error;
    return compareStableBytes();
  }
}

async function staged<T>(
  path: string,
  content: string | Buffer,
  commit: (partial: string) => Promise<T>,
): Promise<T> {
  const partial = join(dirname(path), ".ntulearn.part-" + randomUUID());
  const file = await open(partial, "wx", 0o600);
  try {
    try {
      await file.writeFile(content);
    } finally {
      await file.close();
    }
    return await commit(partial);
  } finally {
    try {
      await unlink(partial);
    } catch (error) {
      if (!hasCode(error, "ENOENT")) throw error;
    }
  }
}

export async function publish(path: string, content: string | Buffer): Promise<boolean> {
  const body = typeof content === "string" ? Buffer.from(content) : content;
  const existing = await sameContents(path, body);
  if (existing === true) return false;
  if (existing === false) throw conflict();
  return staged(path, body, async (partial) => {
    try {
      await link(partial, path);
      return true;
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
      if ((await sameContents(path, body)) === true) return false;
      throw conflict();
    }
  });
}

export async function writeAtomic(path: string, content: string | Buffer): Promise<void> {
  await staged(path, content, async (partial) => {
    const current = await entry(path);
    if (current !== null && !current.isFile()) throw conflict();
    await rename(partial, path);
  });
}
