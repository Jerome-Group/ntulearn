import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { checkBody, verifyLesson } from "../src/media/lesson.ts";
import { sha256 } from "../src/sync/files.ts";

const videoSha256 = sha256("sample recording");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC",
  "base64",
);
const name = sha256(png) + ".png";
const image = "![Slope of the line](./assets/" + name + ")";
const text = String.raw`## 00:07:14 · Derivative

The derivative $f'(x)=2x$ on [0,1] (a closed interval) is increasing. For $0<x<1$:

$$
\begin{aligned}
a&<b \\
b&>c \text{ if } x\in\{1,2\}.
\end{aligned}
$$
`;
const body = text + "\n" + image + "\n";

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lesson-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, "Recordings", videoSha256);
  const markdownPath = join(folder, "Lesson.md");
  const asset = { name, path: join(folder, "assets", name), sha256: sha256(png) };
  await mkdir(join(folder, "assets"), { recursive: true });
  await writeFile(markdownPath, body);
  await writeFile(asset.path, png);
  return {
    root,
    lesson: { videoSha256, markdownPath, markdownSha256: sha256(body), assets: [asset] },
    asset,
  };
}

test("verifyLesson accepts a pinned local lesson, a lesson without images and legacy records", async (t) => {
  const { root, lesson } = await fixture(t);
  await verifyLesson(root, { videoSha256 });
  await verifyLesson(root, lesson);
  await writeFile(lesson.markdownPath, text);
  await verifyLesson(root, { ...lesson, markdownSha256: sha256(text), assets: [] });
});

test("verifyLesson accepts JPEG and rejects PNG with a .jpg name", async (t) => {
  const { root, lesson, asset } = await fixture(t);
  const jpeg = Buffer.from(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP7//2Q==",
    "base64",
  );
  async function asJpeg(bytes: Buffer) {
    const hash = sha256(bytes);
    const jpegName = hash + ".jpg";
    const path = join(dirname(asset.path), jpegName);
    const draft = body.replace(name, jpegName);
    await writeFile(lesson.markdownPath, draft);
    await writeFile(path, bytes);
    await verifyLesson(root, {
      ...lesson,
      markdownSha256: sha256(draft),
      assets: [{ name: jpegName, path, sha256: hash }],
    });
  }
  await asJpeg(jpeg);
  await assert.rejects(asJpeg(png), /image/i);
});

test("verifyLesson rejects moved, missing and changed files, then accepts restored evidence", async (t) => {
  const { root, lesson, asset } = await fixture(t);
  const moved = asset.path + ".moved";
  await rename(asset.path, moved);
  await assert.rejects(verifyLesson(root, lesson), /missing|changed/i);
  await assert.rejects(
    verifyLesson(root, { ...lesson, assets: [{ ...asset, path: moved }] }),
    /path/i,
  );
  await rename(moved, asset.path);
  await writeFile(asset.path, "different bytes");
  await assert.rejects(verifyLesson(root, lesson), /changed/i);
  await writeFile(asset.path, png);
  await writeFile(lesson.markdownPath, body + "Local edit\n");
  await assert.rejects(verifyLesson(root, lesson), /changed/i);
  await writeFile(lesson.markdownPath, body);
  await verifyLesson(root, lesson);
});

test("verifyLesson rejects partial metadata, noncanonical paths and a symlink ancestor", async (t) => {
  const { root, lesson, asset } = await fixture(t);
  await assert.rejects(verifyLesson(root, { videoSha256, assets: [] }), /manifest/i);
  await assert.rejects(
    verifyLesson(root, {
      ...lesson,
      markdownPath: lesson.markdownPath.replace("Lesson", "./Lesson"),
    }),
    /path/i,
  );
  await assert.rejects(
    verifyLesson(root, { ...lesson, assets: [{ ...asset, name: "../" + name }] }),
    /name/i,
  );
  const assets = join(root, "Recordings", videoSha256, "assets");
  await rename(assets, assets + ".retained");
  await symlink(assets + ".retained", assets);
  await assert.rejects(verifyLesson(root, lesson), /symlink/i);
});

test("verifyLesson rejects invalid UTF-8 and invalid images even when hashes match", async (t) => {
  const { root, lesson, asset } = await fixture(t);
  const invalid = Buffer.from([0xc3, 0x28]);
  await writeFile(lesson.markdownPath, invalid);
  await assert.rejects(
    verifyLesson(root, { ...lesson, markdownSha256: sha256(invalid) }),
    /UTF-8/i,
  );
  const imageBytes = Buffer.from(png);
  imageBytes.writeUInt32BE(0, 16);
  const hash = sha256(imageBytes);
  const newName = hash + ".png";
  const newPath = join(dirname(asset.path), newName);
  const next = body.replace(name, newName);
  await writeFile(lesson.markdownPath, next);
  await writeFile(newPath, imageBytes);
  await assert.rejects(
    verifyLesson(root, {
      ...lesson,
      markdownSha256: sha256(next),
      assets: [{ name: newName, path: newPath, sha256: hash }],
    }),
    /image/i,
  );
});

test("checkBody requires listed images once, on standalone lines with alt text", () => {
  checkBody(body, [name]);
  assert.throws(() => checkBody(body, []), /image/i);
  assert.throws(() => checkBody(text, [name]), /image/i);
  assert.throws(() => checkBody(body + image, [name]), /image/i);
  assert.throws(() => checkBody(text + " \n", [name, name]), /image/i);
  assert.throws(() => checkBody(text + "See " + image, [name]), /image/i);
  assert.throws(() => checkBody(text + image.replace("Slope of the line", " "), [name]), /image/i);
  assert.throws(() => checkBody("\r\n\t  ", []), /empty/i);
});

test("checkBody rejects markup, arbitrary links and unsafe TeX", () => {
  for (const injection of [
    "<picture><source srcset=local></picture>",
    "<!-- unexpected Markdown -->",
    "[external](example)",
    "[source]: ./outside",
    "[[wikilink]]",
    "https://example.test",
    "//example.test",
    "mailto:someone@example.test",
    "![remote](https://example.test/figure.png)",
    String.raw`$\href{outside}{next}$`,
    String.raw`$\htmlData{key=foo}{x}$`,
    String.raw`$\input {outside}$`,
    String.raw`$\def\later{x}$`,
    String.raw`$\write18{x}$`,
  ]) {
    assert.throws(
      () => checkBody(text + "\n" + injection, []),
      /link|html|url|tex|image/i,
      injection,
    );
  }
});

test("malformed math cannot become a frozen lesson", () => {
  checkBody("Code `d$x`, $\\ln(x)$ and $\\int_0^1 t^2\\,dt$.", []);
  for (const s of ["$\\frac{1}$", "$x+1", "$$\nx_{2\n$$", "$\\unknown{y}$"])
    assert.throws(() => checkBody(s, []), /math|TeX/);
});
