import { play } from "./playback.ts";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright";
import { Problem, type Site } from "../config.ts";
import type { CourseSnapshot } from "../ntulearn/client.ts";
import { SessionRequired } from "../ntulearn/session.ts";
import { courseUrl, isCampusUrl, isSignInUrl, parseUrl } from "../ntulearn/urls.ts";
import { inside, writeAtomic } from "../sync/files.ts";
import { type Embed, type Provider, originOf, recordingLinks } from "./embeds.ts";
import { isPlayerHost, mediaUrl } from "./gallery.ts";
import { mediaDirectory } from "./library.ts";
import { type Capture, download, videoOption } from "./provider.ts";
import { session } from "./session.ts";

export function frameMatches(value: string, id: string) {
  const u = mediaUrl(value);
  if (!u) return false;
  if (u.hostname === "ntulearnv1.ntu.edu.sg")
    return (
      /^\/browseandembed\/index\/media(?:-redirect)?\/entryid\//.test(u.pathname) &&
      u.pathname.split("/")[5] === id
    );
  if (!isPlayerHost(u)) return false;
  const parts = u.pathname.split("/");
  const i = parts.indexOf("entry_id");
  return i >= 0 ? parts[i + 1] === id : u.searchParams.get("entry_id") === id;
}

function checkSession(page: Page) {
  if (isSignInUrl(parseUrl(page.url()))) throw new SessionRequired();
}

async function openPage(page: Page, entry: Embed, snapshot: CourseSnapshot) {
  const { item, folders, title } = originOf(entry, snapshot) ?? {};
  const course = courseUrl(snapshot.course.id);
  const direct = mediaUrl(entry.url);
  if (!direct) throw new Problem("Review the course video link.");
  if (direct.hostname !== "ntulearnv1.ntu.edu.sg") {
    await page.goto(entry.url, { waitUntil: "domcontentloaded", timeout: 30000 });
  } else if (
    item?.contentHandler === "resource/x-bb-document" &&
    item.parentId &&
    /^_[0-9]+_[0-9]+$/.test(item.parentId)
  ) {
    const target = course.replace(/\/outline$/, "/document/" + item.parentId);
    await page.goto(target, { waitUntil: "domcontentloaded", timeout: 30000 });
    checkSession(page);
    if (page.url() !== target) throw new Problem("The course document did not open.");
  } else if (item?.contentHandler === "resource/x-bb-blti-link" && folders) {
    await page.goto(course, { waitUntil: "domcontentloaded", timeout: 30000 });
    checkSession(page);
    for (const folder of folders) {
      const button = page
        .locator('button[data-analytics-id="content.item.folder.toggleFolder.button"]')
        .and(page.getByText(folder.title, { exact: true }));
      if ((await button.getAttribute("aria-expanded", { timeout: 12000 })) === "false")
        await button.click({ timeout: 6000 });
    }
    const link = page
      .locator('a[data-analytics-id="content.item.course.outline.courseContent.link"]')
      .and(page.getByText(item.title, { exact: true }));
    if (
      !isCampusUrl(parseUrl(page.url())) ||
      new URL(page.url()).pathname !== new URL(course).pathname
    )
      throw new Problem("Unexpected video launch page.");
    await link.click({ timeout: 8000 });
  } else throw new Problem("Open this embedded recording in its original course.");
  return title ?? entry.title;
}

async function findPlayer(page: Page, id: string) {
  for (let i = 0; i < 52; i++) {
    checkSession(page);
    for (const frame of page.frames()) {
      const host = frame.url() === "about:blank" ? frame.parentFrame() : frame;
      if (host && frameMatches(host.url(), id) && (await frame.locator("video").count()))
        return frame;
    }
    await page.waitForTimeout(300);
  }
  throw new Problem("No matching player opened in the course.");
}

export function shareStatus(provider: Provider, url: string, body: string) {
  const actual = parseUrl(url);
  if (!actual || actual.protocol !== "https:" || actual.username || actual.password || actual.port)
    return "Unexpected recording destination.";
  if (isSignInUrl(actual)) return provider + " sign-in required.";
  if (
    provider === "Zoom"
      ? !/^(?:[\w-]+\.)?zoom\.us$/.test(actual.hostname)
      : !/^entuedu(?:-my)?\.sharepoint\.com$/.test(actual.hostname)
  )
    return "Unexpected recording destination.";
  if (
    /recording (?:does not exist|has expired|has been deleted|is no longer available)|file (?:was deleted|does not exist)/i.test(
      body,
    )
  )
    return "Recording no longer available.";
  if (
    /\/(?:signin|login|sso)(?:\/|$)/i.test(actual.pathname) ||
    /sign in to (?:view|access|watch)/i.test(body)
  )
    return provider + " sign-in required.";
  if (/enter (?:the )?(?:recording )?(?:password|passcode)/i.test(body))
    return "Recording passcode required.";
  if (/access denied|you (?:don't|do not) have (?:access|permission)|request access/i.test(body))
    return "Recording access refused.";
  return undefined;
}

async function sharePage(page: Page, entry: Embed) {
  const provider = entry.provider!;
  if (
    !recordingLinks(entry.url).some(
      (s) => s.id === entry.id && s.provider === provider && s.url === entry.url,
    )
  )
    throw new Problem("Unconfirmed course recording link.");
  const response = await page.goto(entry.url, { waitUntil: "domcontentloaded", timeout: 30000 });
  for (let i = 0; i < 30; i++) {
    const body = await page
      .locator("body")
      .innerText({ timeout: 3000 })
      .catch(() => "");
    const issue = shareStatus(provider, page.url(), body);
    if (issue) throw new Problem(issue);
    if (response?.ok() && (await page.locator("video").count())) return page.mainFrame();
    await page.waitForTimeout(400);
  }
  throw new Problem(provider + " player unavailable.");
}

async function inspectEmbed(page: Page, entry: Embed, site: Site, snapshot: CourseSnapshot) {
  const title = entry.provider ? entry.title : await openPage(page, entry, snapshot);
  const player = entry.provider ? await sharePage(page, entry) : await findPlayer(page, entry.id);
  const playback = await play(player);
  const folder = await inside(site.destination, join(mediaDirectory, entry.id));
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const result: Capture = {
    id: entry.id,
    title,
    ...session({ title, context: entry.page, weekStarts: site.weekStarts }),
    ...playback,
    assets: [],
    issues: [],
  };
  if (!result.played) result.issues.push("Online playback unconfirmed.");
  const controls = player
    .locator("button,a,[role=button],[role=menuitem]")
    .filter({ visible: true });
  const offered = await controls.evaluateAll((nodes) =>
    nodes
      .map((n) => n.getAttribute("aria-label") || n.getAttribute("title") || n.textContent || "")
      .filter((label) => /^download\b/i.test(label.trim())),
  );
  if (offered.length) {
    const option = videoOption(player, !!entry.provider);
    if (result.played && (await option.count()) === 1) {
      const file = await download(option, site, folder, "mp4", result.duration, entry.provider);
      result.assets.push(file);
      result.video = {
        id: entry.id,
        title,
        context: entry.page,
        path: file.path,
        duration: result.duration,
      };
    } else result.issues.push("Review the provider's download options.");
  }
  await writeAtomic(await inside(folder, "embed.json"), JSON.stringify(result, null, 2) + "\n");
  return result;
}

export type Accept = (id: string, result: Capture | string) => void;
export async function visitEmbeds(
  context: BrowserContext,
  snapshot: CourseSnapshot,
  site: Site,
  entries: Embed[],
  accept: Accept,
) {
  if (site.courseId !== snapshot.course.id) throw new Problem("Different course in media scan.");
  for (const entry of entries) {
    const prior = new Set(context.pages());
    const page = await context.newPage();
    let result: Capture | string;
    try {
      result = await inspectEmbed(page, entry, site, snapshot);
    } catch (error) {
      if (error instanceof SessionRequired) throw error;
      result =
        (entry.provider ? entry.provider + " · " + entry.title.slice(0, 120) + " · " : "") +
        (error instanceof Problem ? error.message : "Could not open this embedded player.");
    } finally {
      for (const tab of context.pages()) if (!prior.has(tab)) await tab.close();
    }
    accept(entry.id, result);
  }
}
