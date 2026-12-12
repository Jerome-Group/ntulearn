import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { isDirectoryPresent, isFilePresent } from "./files.mjs";
import { assertDestinationPath, safeSegment, unnumbered } from "./paths.mjs";

export function numberingOf(destination, expected) {
  const tree = treeOf(expected);
  const listings = new Map();
  const walk = (segments, atLeaf) =>
    locate(destination, destination, tree, segments.map(safeSegment), listings, atLeaf);
  const first = async (segments, atLeaf) => {
    for await (const found of walk(segments, atLeaf)) return relative(destination, found);
    return null;
  };

  return {
    find: (segments) => first(segments, fileAt),
    findAll: async (segments) => {
      const found = [];
      for await (const path of walk(segments, fileAt)) found.push(relative(destination, path));
      return found;
    },
    directory: (segments) => first(segments, directoryAt),
  };
}

async function* locate(destination, directory, siblings, [segment, ...rest], listings, atLeaf) {
  await assertDestinationPath(destination, directory);
  for (const name of await numberedCandidates(directory, siblings, segment, listings)) {
    const path = join(directory, name);
    await assertDestinationPath(destination, path);
    if (rest.length)
      yield* locate(destination, path, siblings.get(segment), rest, listings, atLeaf);
    else {
      const found = await atLeaf(path);
      if (found) yield found;
    }
  }
}

async function fileAt(path) {
  return (await isFilePresent(path)) ? path : null;
}

async function directoryAt(path) {
  return (await isDirectoryPresent(path)) ? path : null;
}

async function numberedCandidates(directory, siblings, segment, listings) {
  const entries = await listing(directory, listings);
  const exact = entries.has(segment) ? [segment] : [];
  if (ambiguousAmongSiblings(siblings, segment)) return exact;

  const name = unnumbered(segment);
  const moved = [...entries]
    .filter((entry) => entry !== segment && unnumbered(entry) === name)
    .sort();
  return [...exact, ...moved];
}

function ambiguousAmongSiblings(siblings, segment) {
  const name = unnumbered(segment);
  return [...siblings.keys()].some((each) => each !== segment && unnumbered(each) === name);
}

async function listing(directory, listings) {
  if (!listings.has(directory)) {
    listings.set(
      directory,
      readdir(directory).then(
        (names) => new Set(names),
        () => new Set(),
      ),
    );
  }
  return listings.get(directory);
}

function treeOf(expected) {
  const root = new Map();
  for (const segments of expected) {
    let node = root;
    for (const segment of segments.map(safeSegment)) {
      if (!node.has(segment)) node.set(segment, new Map());
      node = node.get(segment);
    }
  }
  return root;
}
