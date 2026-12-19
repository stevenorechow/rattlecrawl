// Headless-browser rendering through Playwright, for pages that build their
// content with JavaScript, for screenshots and for page actions. Playwright
// is an optional dependency: if it cannot be loaded, render() throws and
// callers fall back to plain HTTP.

import { checkTarget, normalizeUrl, USER_AGENT } from "./fetch.js";
import { detectBlock } from "./block.js";

export type Action =
  | { type: "wait"; milliseconds?: number; selector?: string }
  | { type: "click"; selector: string }
  | { type: "write"; text: string; selector?: string }
  | { type: "press"; key: string }
  | { type: "scroll"; direction?: "up" | "down"; amount?: number }
  | { type: "screenshot"; fullPage?: boolean }
  | { type: "executeJavascript"; script: string };

export interface RenderOptions {
  waitFor?: number;
  timeoutMs?: number;
  screenshot?: boolean;
  fullPage?: boolean;
  actions?: Action[];
  mobile?: boolean;
  headers?: Record<string, string>;
  /** Use Chromium's own user agent instead of rattlecrawl's, as a normal visitor's browser would. */
  browserUserAgent?: boolean;
}

export interface RenderResult {
  url: string;
  status: number;
  html: string;
  screenshot?: string; // data URL
  actionScreenshots: string[];
  actionResults: unknown[];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Browser = any;
let browserPromise: Promise<Browser> | null = null;

// RATTLECRAWL_PROXY, split into the parts Playwright wants.
function browserProxy(): { server: string; username?: string; password?: string } | null {
  const p = process.env.RATTLECRAWL_PROXY;
  if (!p) return null;
  const u = new URL(p);
  const out = { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username) || undefined, password: decodeURIComponent(u.password) || undefined };
  return out;
}

async function browser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = (async () => {
      let pw: { chromium: { launch(o: object): Promise<Browser> } };
      try {
        pw = (await import("playwright" as string)) as typeof pw;
      } catch {
        const { createRequire } = await import("node:module");
        pw = createRequire(import.meta.url)("playwright");
      }
      const exe = process.env.RATTLECRAWL_CHROMIUM;
      const proxy = browserProxy();
      return pw.chromium.launch({ ...(exe ? { executablePath: exe, args: ["--no-sandbox"] } : {}), ...(proxy ? { proxy } : {}) });
    })();
    browserPromise.catch(() => (browserPromise = null));
  }
  return browserPromise;
}

export async function closeBrowser(): Promise<void> {
  if (browserPromise) {
    const b = await browserPromise.catch(() => null);
    browserPromise = null;
    await b?.close();
  }
}

export async function renderAvailable(): Promise<boolean> {
  try {
    await browser();
    return true;
  } catch {
    return false;
  }
}

/** Wraps a user script so that it evaluates to its value: an expression, or statements that may `return`. */
export function wrapScript(src: string): string {
  const expr = `(async () => (\n${src}\n))()`;
  try {
    new Function(expr);
    return expr;
  } catch {
    return `(async () => {\n${src}\n})()`;
  }
}

export async function render(input: string, opts: RenderOptions = {}): Promise<RenderResult> {
  const url = normalizeUrl(input);
  await checkTarget(url);
  const b = await browser();
  const context = await b.newContext({
    ...(opts.browserUserAgent ? {} : { userAgent: USER_AGENT }),
    viewport: opts.mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    isMobile: !!opts.mobile,
    extraHTTPHeaders: opts.headers,
  });
  try {
    const page = await context.newPage();
    // Re-check every request the page makes, so a public page cannot pull the
    // browser onto a private address.
    await page.route("**/*", async (route: { request(): { url(): string }; abort(): Promise<void>; continue(): Promise<void> }) => {
      try {
        await checkTarget(new URL(route.request().url()));
        await route.continue();
      } catch {
        await route.abort();
      }
    });
    // The last response for the page itself: a bot check may reload the page
    // after the first one.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let mainResponse: any = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    page.on("response", (r: any) => {
      if (r.request().isNavigationRequest() && r.frame() === page.mainFrame()) mainResponse = r;
    });
    const timeout = opts.timeoutMs ?? 30_000;
    const response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout });
    mainResponse ??= response;
    await page.waitForLoadState("networkidle", { timeout: Math.min(timeout, 10_000) }).catch(() => {});
    // A JavaScript bot check (such as Cloudflare's "Just a moment...") runs in
    // the page and then reloads it. Give it time to finish.
    for (let waited = 0; waited < Math.min(timeout, 15_000); waited += 1000) {
      const html = await page.content().catch(() => "");
      if (!detectBlock(mainResponse?.status() ?? 200, {}, html)) break;
      await page.waitForNavigation({ timeout: 1000, waitUntil: "domcontentloaded" }).catch(() => null);
    }
    if (opts.waitFor) await page.waitForTimeout(opts.waitFor);
    const actionScreenshots: string[] = [];
    const actionResults: unknown[] = [];
    for (const a of opts.actions ?? []) {
      switch (a.type) {
        case "wait":
          if (a.selector) await page.waitForSelector(a.selector, { timeout });
          else await page.waitForTimeout(a.milliseconds ?? 1000);
          break;
        case "click":
          await page.click(a.selector, { timeout });
          break;
        case "write":
          if (a.selector) await page.fill(a.selector, a.text, { timeout });
          else await page.keyboard.type(a.text);
          break;
        case "press":
          await page.keyboard.press(a.key);
          break;
        case "scroll":
          await page.mouse.wheel(0, (a.direction === "up" ? -1 : 1) * (a.amount ?? 900));
          await page.waitForTimeout(300);
          break;
        case "screenshot": {
          const png: Buffer = await page.screenshot({ fullPage: !!a.fullPage });
          actionScreenshots.push("data:image/png;base64," + png.toString("base64"));
          break;
        }
        case "executeJavascript":
          // A script may be an expression ("document.title") or statements with a return ("return n * 2"), as
          // Firecrawl's clients send both. Use the expression form if it parses, else the function-body form. The
          // choice is made here in Node, where new Function only checks syntax, so the page's CSP plays no part.
          actionResults.push(await page.evaluate(wrapScript(a.script)));
          break;
      }
    }
    let screenshot: string | undefined;
    if (opts.screenshot) {
      const png: Buffer = await page.screenshot({ fullPage: !!opts.fullPage });
      screenshot = "data:image/png;base64," + png.toString("base64");
    }
    return {
      url: page.url(),
      status: mainResponse?.status() ?? 200,
      html: await page.content(),
      screenshot,
      actionScreenshots,
      actionResults,
    };
  } finally {
    await context.close();
  }
}
