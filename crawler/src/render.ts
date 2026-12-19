// Headless-browser rendering through Playwright, for pages that build their
// content with JavaScript, for screenshots and for page actions. Playwright
// is an optional dependency: if it cannot be loaded, render() throws and
// callers fall back to plain HTTP.

import { checkTarget, normalizeUrl, USER_AGENT } from "./fetch.js";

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
      return pw.chromium.launch(exe ? { executablePath: exe, args: ["--no-sandbox"] } : {});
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
    userAgent: USER_AGENT,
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
    const timeout = opts.timeoutMs ?? 30_000;
    const response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout });
    await page.waitForLoadState("networkidle", { timeout: Math.min(timeout, 10_000) }).catch(() => {});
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
      status: response?.status() ?? 200,
      html: await page.content(),
      screenshot,
      actionScreenshots,
      actionResults,
    };
  } finally {
    await context.close();
  }
}
