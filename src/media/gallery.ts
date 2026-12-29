import type { BrowserContext, Frame, Page } from "playwright";
import type { CourseSnapshot } from "../ntulearn/client.ts";
import { courseUrl, isCampusUrl, isSignInUrl, parseUrl } from "../ntulearn/urls.ts";
import { SessionRequired } from "../ntulearn/session.ts";
import { Problem } from "../config.ts";

const label =
  /\b(?:media gallery|course media|lecture recordings?|class recordings?|recorded lectures?|video gallery)\b/i;
const entryId = /^[01]_[a-z0-9]{6,24}$/i;
const cardSelector = 'a[href*="/media/"],[data-entry-id],[data-kaltura-entry-id]';

export type Card = { id: string; title: string; detail: string | null; metadata: string };
export type Gallery = {
  status: "absent" | "empty" | "complete" | "partial";
  total: number | null;
  cards: Card[];
  issues: string[];
};

export function isPlayerHost(url: URL) {
  return url.hostname === "api.sg.kaltura.com" || url.hostname === "api.sgp2.ovp.kaltura.com";
}

export function mediaUrl(value: string) {
  const url = parseUrl(value);
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password) return null;
  return /^(?:[\w-]+\.)+(?:kaltura\.com|ntu\.edu\.sg)$/.test(url.hostname) ? url : null;
}

export function launches(snapshot: CourseSnapshot) {
  const pages = new Set<string>();
  for (const item of snapshot.items) {
    if (!label.test(item.title)) continue;
    for (const detail of Object.values(item.contentDetail ?? {})) {
      for (const link of [
        detail?.launchUrl,
        detail?.launchLink,
        detail?.placement?.launchLink,
        detail?.url,
      ]) {
        if (!link) continue;
        const url = parseUrl(link.replaceAll("&amp;", "&"));
        if (
          !isCampusUrl(url) ||
          url.pathname !== "/webapps/blackboard/execute/blti/launchPlacement"
        )
          continue;
        const q = url.searchParams;
        if (
          q.size !== 4 ||
          q.get("course_id") !== snapshot.course.id ||
          q.get("content_id") !== item.id ||
          !/^[\w.:-]+$/.test(q.get("blti_placement_id") ?? "") ||
          q.get("wrapped") !== "true"
        )
          throw new Problem("Gallery launch does not match the course and content item.");
        pages.add(url.href);
      }
    }
  }
  return [...pages];
}

export function cardId(url: URL) {
  return url.pathname.split("/").find((part) => entryId.test(part)) ?? null;
}

export function fromCard(
  raw: { id: string; href: string; title: string; metadata: string },
  base: string,
): Card | null {
  const address = raw.href ? parseUrl(raw.href, base) : null;
  const detail = address && mediaUrl(address.href);
  const fromLink = detail && cardId(detail);
  const id = entryId.test(raw.id) ? raw.id : fromLink;
  if (!id || (fromLink && fromLink !== id)) return null;
  const title = raw.title
    .split("\n")[0]!
    .replace(/\s+\d+ of \d+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return {
    id,
    title: /^[\d:./ ]+$/.test(title) ? "" : title.slice(0, 500),
    detail:
      detail && fromLink && detail.pathname.startsWith("/media/")
        ? detail.origin + detail.pathname
        : null,
    metadata: raw.metadata.slice(0, 700),
  };
}

export function countHint(text: string) {
  const n =
    text.match(/\b(\d+)\s+(?:media|entries|videos?|recordings?)\b/i)?.[1] ??
    text.match(/\btotal\s*:?\s*(\d+)\b/i)?.[1];
  return n !== undefined
    ? Number(n)
    : /\b(?:no media|no entries|no videos|gallery is empty)\b/i.test(text)
      ? 0
      : null;
}

async function items(frame: Frame) {
  const raw = await frame.locator(cardSelector).evaluateAll((nodes) =>
    nodes.flatMap((node) => {
      const a =
        node.closest(
          "article,li,[data-entry-id],[data-kaltura-entry-id],.media-item,.gallery-item,.thumbnail,[class*='card']",
        ) ?? node;
      if (
        !(a instanceof HTMLElement) ||
        !a.getClientRects().length ||
        a.closest('[hidden],[aria-hidden="true"]')
      )
        return [];
      const link = node.closest("a") ?? a.querySelector('a[href*="/media/"]');
      const text = a.innerText.trim();
      if (
        /\b(?:unpublished|not published|not available|draft|hidden)\b/i.test(
          a.getAttribute("data-status") ?? "",
        )
      )
        return [];
      return [
        {
          id: a.getAttribute("data-entry-id") ?? a.getAttribute("data-kaltura-entry-id") ?? "",
          href: link?.getAttribute("href") ?? "",
          title:
            a.querySelector("h1,h2,h3,h4,.title")?.textContent?.trim() ||
            link?.getAttribute("title") ||
            link?.innerText.trim() ||
            text.split("\n")[0] ||
            "",
          metadata: text.slice(0, 700),
        },
      ];
    }),
  );
  const cards: Card[] = [];
  let invalid = 0;
  for (const row of raw) {
    const card = fromCard(row, frame.url());
    if (card) cards.push(card);
    else if (row.id || row.href.includes("/media/t/")) invalid++;
  }
  const text = await frame.locator("body").innerText({ timeout: 3000 });
  return { cards, total: countHint(text), invalid };
}

function check(page: Page) {
  if (isSignInUrl(parseUrl(page.url()))) throw new SessionRequired();
}

async function findSurface(page: Page) {
  for (let i = 0; i < 45; i++) {
    check(page);
    for (const frame of page.frames()) {
      if (!mediaUrl(frame.url())) continue;
      if (
        (await frame.locator(cardSelector).count()) ||
        (await frame.getByText(/\b(?:\d+ media|no media|gallery is empty|no entries)\b/i).count())
      )
        return frame;
    }
    await page.waitForTimeout(400);
  }
  return null;
}

export async function walk(frame: Frame) {
  const unique = new Map<string, Card>();
  const issues: string[] = [];
  let total: number | null = null,
    stale = 0;
  for (let i = 0; i < 120; i++) {
    const current = await items(frame);
    if (current.total != null) {
      if (total !== null && total !== current.total)
        issues.push("Gallery count changed during the walk.");
      total = current.total;
    }
    const before = unique.size;
    for (const card of current.cards) {
      const old = unique.get(card.id);
      if (!old || (!old.title && card.title) || (!old.detail && card.detail))
        unique.set(card.id, card);
    }
    if (current.invalid) issues.push("Unidentified gallery entries.");
    if (total !== null && unique.size >= total) break;
    stale = before === unique.size ? stale + 1 : 0;
    if (stale >= 4) break;
    const more = frame
      .locator("a,button,[role=button]")
      .filter({
        hasText:
          /^\s*(?:(?:load|show|view) more(?: media| videos| entries)?|next(?: page)?|›)\s*$/i,
      })
      .first();
    if ((await more.isVisible()) && (await more.isEnabled())) await more.click({ timeout: 4000 });
    else await frame.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await frame.page().waitForTimeout(1200);
  }
  if (total === null || total !== unique.size)
    issues.push("Incomplete or unconfirmed gallery count.");
  return { total, cards: [...unique.values()], issues: [...new Set(issues)] };
}

async function outline(page: Page, snapshot: CourseSnapshot) {
  const id = snapshot.course.id;
  await page.goto(courseUrl(id), { waitUntil: "domcontentloaded" });
  check(page);
  const content = page.locator(
    'a[data-launch-handle],button[data-analytics-id*="loadMoreButton"],[data-analytics-id*="course.outline"],[data-content-id]',
  );
  const message = "Content is on its way!";
  const empty = page
    .locator("course-content-outline.js-student-view-empty")
    .filter({ visible: true, hasText: message })
    .first();
  const ready = (snapshot.items.length ? content : content.or(empty)).first();
  await ready.waitFor({ state: "attached", timeout: 12000 }).catch(() => {});
  const course = new URL(courseUrl(id));
  if (parseUrl(page.url())?.pathname === course.pathname.replace("/outline", "/cl/outline")) {
    const frame = page.frames().find((f) => {
      const u = parseUrl(f.url());
      return isCampusUrl(u) && u.pathname.startsWith("/webapps/blackboard/");
    });
    if (!frame) throw new Problem("Classic course menu unavailable.");
    const links = frame.locator("a").filter({ visible: true });
    if (!(await links.count())) throw new Problem("Classic course menu empty.");
    const tool = links.filter({ hasText: label }).first();
    if (!(await tool.isVisible())) return false;
    const target = parseUrl((await tool.getAttribute("href")) ?? "", frame.url());
    if (!isCampusUrl(target)) throw new Problem("Review the classic gallery link.");
    await tool.click({ timeout: 8000 });
    return true;
  }
  for (let i = 0; i < 80; i++) {
    check(page);
    const more = page
      .locator('button[data-analytics-id*="loadMoreButton"]')
      .filter({ visible: true })
      .first();
    if (
      !(await more.isVisible()) ||
      !(await more.isEnabled()) ||
      /no more|all .+ loaded/i.test(
        (await more.innerText()) + " " + ((await more.getAttribute("aria-label")) ?? ""),
      )
    )
      break;
    if (i === 79) throw new Problem("Course outline pagination did not complete.");
    if (!/^load (?:\d+ )?more content items?$/i.test((await more.innerText()).trim()))
      throw new Problem("Unexpected pagination control.");
    await more.evaluate((node) => {
      if (node instanceof HTMLButtonElement && !node.disabled) node.click();
    });
    await page.waitForTimeout(650);
  }
  if (parseUrl(page.url())?.pathname !== new URL(courseUrl(id)).pathname)
    throw new Problem("Course outline unavailable.");
  const button = page
    .locator("button,a,[role=button],[role=link]")
    .filter({ hasText: label, visible: true })
    .first();
  if (!(await button.isVisible())) {
    if (
      !(await content.count()) &&
      (snapshot.items.length ||
        !(await empty.isVisible()) ||
        !(await empty.innerText({ timeout: 1500 })).includes(message))
    )
      throw new Problem("Course content did not finish loading.");
    return false;
  }
  await button.click({ timeout: 6000 });
  return true;
}

export type VisitGallery = (frame: Frame, cards: Card[]) => Promise<void>;
export async function gallery(
  context: BrowserContext,
  snapshot: CourseSnapshot,
  visit?: VisitGallery,
): Promise<Gallery> {
  const urls = launches(snapshot);
  const cards = new Map<string, Card>(),
    issues: string[] = [];
  let total: number | null = 0;
  for (const url of urls.length ? urls : [null]) {
    const page = await context.newPage();
    const prior = new Set(context.pages());
    try {
      if (url) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
      else if (!(await outline(page, snapshot))) {
        if (snapshot.items.some((x) => label.test(x.title)))
          issues.push("Gallery link missing from the outline.");
        else return { status: "absent", cards: [], total: null, issues: [] };
        continue;
      }
      const opened = context.pages().find((p) => !prior.has(p)) ?? page;
      const frame = await findSurface(opened);
      if (!frame) {
        issues.push("Gallery did not open.");
        total = null;
        continue;
      }
      const surface = await walk(frame);
      for (const c of surface.cards) cards.set(c.id, c);
      issues.push(...surface.issues);
      if (visit) await visit(frame, surface.cards);
      total = total === null || surface.total === null ? null : total + surface.total;
    } catch (error) {
      if (error instanceof SessionRequired) throw error;
      issues.push(error instanceof Problem ? error.message : "Could not inspect gallery.");
      total = null;
    } finally {
      for (const p of context.pages()) if (p === page || !prior.has(p)) await p.close();
    }
  }
  return {
    status: issues.length ? "partial" : cards.size ? "complete" : "empty",
    total,
    cards: [...cards.values()],
    issues,
  };
}
