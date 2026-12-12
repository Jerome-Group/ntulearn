import { chmod, mkdir } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import type { BrowserContext, Page } from "playwright";
import { COURSES_URL, isCampusUrl, isIdentityProviderUrl, parseUrl } from "./urls.ts";

const XSRF_HEADER = "x-blackboard-xsrf";
const SIGN_IN_AGAIN = "Run: npm run login";
const SIGN_IN_REDIRECT_TIMEOUT_MS = 60_000;
const TOKEN_TIMEOUT_MS = 10_000;

export class LaunchFailure extends Error {}

export class SessionRequired extends Error {
  constructor(message = "The saved NTULearn session needs sign-in.") {
    super(`${message} ${SIGN_IN_AGAIN}`);
    this.name = "SessionRequired";
  }
}

export async function openLoginWindow(profilePath: string) {
  const { context, page } = await openSession(profilePath, false, async (page) => {
    await page.goto(COURSES_URL, { waitUntil: "domcontentloaded" });
  });
  return { page, close: () => closeContext(context) };
}

export function openSignedInContext(profilePath: string) {
  return openSession(profilePath, true, async (page) => {
    let token = "";
    page.on("request", (request) => {
      if (isCampusUrl(parseUrl(request.url()))) token ||= request.headers()[XSRF_HEADER] ?? "";
    });
    try {
      await page.goto(COURSES_URL, { waitUntil: "domcontentloaded" });
      await page.waitForURL("https://ntulearn.ntu.edu.sg/ultra/**", {
        timeout: SIGN_IN_REDIRECT_TIMEOUT_MS,
      });
    } catch {
      const location = parseUrl(page.url());
      if (isIdentityProviderUrl(location)) {
        throw new SessionRequired("NTULearn sign-in stalled at the identity provider.");
      }
      throw new SessionRequired("NTULearn did not reach the signed-in course page.");
    }

    const waitForToken = async () => {
      const deadline = Date.now() + TOKEN_TIMEOUT_MS;
      while (!token && Date.now() < deadline) await sleep(250);
    };
    await waitForToken();
    if (!token) {
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForToken();
    }
    if (!token) throw new SessionRequired("Could not capture the NTULearn session token.");
    return token;
  }).then(({ context, result }) => ({ context, token: result }));
}

export async function closeContext(context: BrowserContext): Promise<void> {
  try {
    await context.close();
  } catch {
    throw Object.assign(
      new Error("Browser cleanup is unconfirmed. Inspect the owned session before retrying."),
      { code: "NTULEARN_BROWSER_CLEANUP" },
    );
  }
}

async function openSession<T>(
  profilePath: string,
  headless: boolean,
  start: (page: Page) => Promise<T>,
) {
  if (!isAbsolute(profilePath)) {
    throw new Error("NTULearn profile path must be an absolute filesystem path.");
  }
  if (/%[0-9a-f]{2}/i.test(profilePath)) {
    throw new Error("NTULearn profile path is URL-encoded. Use fileURLToPath for a file URL.");
  }
  let context: BrowserContext;
  try {
    await mkdir(profilePath, { recursive: true });
    await chmod(profilePath, 0o700);
    context = await chromium.launchPersistentContext(profilePath, {
      channel: "chrome",
      headless,
      viewport: headless ? { width: 1280, height: 900 } : null,
    });
  } catch {
    throw new LaunchFailure("Could not launch Chrome with the NTULearn profile.");
  }

  try {
    const page = context.pages()[0] ?? (await context.newPage());
    return { context, page, result: await start(page) };
  } catch (error) {
    await closeContext(context);
    if (error instanceof SessionRequired) throw error;
    throw new Error("Could not open the NTULearn course page.");
  }
}
