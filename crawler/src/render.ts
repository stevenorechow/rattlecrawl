// Headless-browser rendering through Playwright, for pages that build their
// content with JavaScript, for screenshots and for page actions. Playwright
// is an optional dependency: if it cannot be loaded, render() throws and
// callers fall back to plain HTTP.

import { checkTarget, normalizeUrl, proxyMode, USER_AGENT, type Via } from "./fetch.js";
import { detectBlock } from "./block.js";
import type { StorageState } from "./profiles.js";

export type Action =
  | { type: "wait"; milliseconds?: number; selector?: string }
  | { type: "click"; selector: string }
  | { type: "write"; text: string; selector?: string }
  | { type: "press"; key: string }
  | { type: "scroll"; direction?: "up" | "down"; amount?: number }
  | { type: "screenshot"; fullPage?: boolean }
  | { type: "executeJavascript"; script: string }
  | { type: "scrape" }
  | { type: "pdf"; landscape?: boolean; format?: string };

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
  /** Cookies and local storage to start with (a saved profile). */
  storageState?: StorageState;
  /** Return the cookies and local storage at the end. */
  returnStorageState?: boolean;
  /** Browser locale, such as "de-DE". */
  locale?: string;
  /** Capture responses whose URL matches one of these globs (* matches anything). */
  networkUrls?: string[];
  /** Measure the styles a brand is read from: button backgrounds, the header, link colours. */
  brandStyles?: boolean;
  /** With RATTLECRAWL_PROXY_MODE=fallback: "proxy" sends this page's traffic through the proxy. Default direct. */
  via?: Via;
  /** Use the full browser with a window instead of the headless one (see fullBrowserEnabled). */
  fullBrowser?: boolean;
}

/** Computed styles of the rendered page, as rgb()/rgba() strings. */
export interface BrandStyles {
  buttons: { background: string; area: number }[];
  header?: string;
  links: { color: string; count: number }[];
  /** The first visible image or inline SVG in a link to the home page or one marked as the logo. */
  logo?: { src?: string; svg?: string };
}

// Runs in the page. Visible elements in the first three screens only.
const BRAND_STYLES_SCRIPT = `(() => {
  const vh = window.innerHeight || 800;
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.top > vh * 3 || r.bottom < 0) return null;
    const s = getComputedStyle(el);
    return s.visibility === "hidden" || s.display === "none" || Number(s.opacity) < 0.5 ? null : { r, s };
  };
  const buttons = [];
  for (const el of document.querySelectorAll('button, [role=button], input[type=submit], input[type=button], a[class*=btn], a[class*=button], a[class*=Button], a[class*=cta]')) {
    if (buttons.length >= 200) break;
    const v = shown(el);
    if (v) buttons.push({ background: v.s.backgroundColor, area: Math.min(v.r.width * v.r.height, 20000) });
  }
  // The header's background: the first opaque element at least 60% of the
  // window wide under a point near the top centre, whatever its tag (HN's is
  // a <td>; centred headers are often three quarters of the width).
  let header;
  const opaque = (c) => { const m = /rgba?\\(([^)]*)\\)/.exec(c); if (!m) return true; const p = m[1].split(/[\\s,\\/]+/).filter(Boolean); return p.length < 4 || Number(p[3]) >= 0.5; };
  for (const y of [8, 30]) {
    for (const el of document.elementsFromPoint(window.innerWidth / 2, y)) {
      const s = getComputedStyle(el);
      if (!opaque(s.backgroundColor)) continue;
      if (el.getBoundingClientRect().width >= window.innerWidth * 0.6) { header = s.backgroundColor; break; }
    }
    if (header) break;
  }
  const counts = new Map();
  let n = 0;
  for (const a of document.querySelectorAll('a[href]')) {
    if (++n > 600) break;
    const v = shown(a);
    if (v) counts.set(v.s.color, (counts.get(v.s.color) || 0) + 1);
  }
  let logo;
  for (const a of document.querySelectorAll('a[href]')) {
    let u;
    try { u = new URL(a.href, location.href); } catch { continue; }
    if (u.origin !== location.origin) continue;
    const home = /^\\/([a-z]{2}(-[a-z]{2,4})?\\/?)?$/i.test(u.pathname) && !u.search;
    const attrs = (a.className && a.className.baseVal !== undefined ? a.className.baseVal : a.className) + " " + a.id + " " + (a.getAttribute("aria-label") || "");
    const marked = /(^|[\\s_"'-])logo([\\s_"'-]|$)/i.test(attrs) && !/customer|partner|client|case-study|logo-?(wall|cloud|grid|carousel)/i.test(attrs);
    if (!home && !marked) continue;
    for (const el of a.querySelectorAll("svg, img")) {
      if (el.closest("svg") !== el && el.tagName.toLowerCase() === "svg") continue;
      if (!shown(el)) continue;
      logo = el.tagName.toLowerCase() === "svg" ? { svg: el.outerHTML.slice(0, 200000) } : { src: el.currentSrc || el.src };
      break;
    }
    if (logo) break;
  }
  return { buttons, header, links: [...counts].map(([color, count]) => ({ color, count })), logo };
})()`;

export interface NetworkCapture {
  url: string;
  method: string;
  status: number;
  contentType: string;
  body?: string;
  truncated?: boolean;
}

const MAX_NETWORK_BODY = 1024 * 1024;
const MAX_NETWORK_ENTRIES = 200;

function globToRegExp(glob: string): RegExp {
  return new RegExp("^" + glob.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
}

export interface RenderResult {
  url: string;
  status: number;
  html: string;
  screenshot?: string; // data URL
  actionScreenshots: string[];
  actionResults: unknown[];
  actionScrapes: { url: string; html: string }[];
  actionPdfs: string[];
  storageState?: StorageState;
  network?: NetworkCapture[];
  brandStyles?: BrandStyles;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Browser = any;
// Two browsers may run: the headless one, and the full browser with a window.
type Kind = "headless" | "full";
const browsers: Partial<Record<Kind, Promise<Browser>>> = {};

// RATTLECRAWL_PROXY, split into the parts Playwright wants.
function browserProxy(): { server: string; username?: string; password?: string } | null {
  const p = process.env.RATTLECRAWL_PROXY;
  if (!p) return null;
  const u = new URL(p);
  const out = { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username) || undefined, password: decodeURIComponent(u.password) || undefined };
  return out;
}

/**
 * Whether a page that the headless browser could not get past a bot check on
 * is tried once more in the full browser, with a window. Some checks refuse
 * the headless build only. Nothing about the browser is disguised: it is
 * Chromium as shipped, and it still tells the page it is automated
 * (navigator.webdriver is true). On wherever there is a display: always on
 * macOS and Windows, and on Linux when DISPLAY is set (Xvfb will do, and the
 * Docker image starts one). It opens a window for the few seconds the page
 * takes. RATTLECRAWL_FULL_BROWSER=0 turns it off.
 */
export function fullBrowserEnabled(): boolean {
  if (process.env.RATTLECRAWL_FULL_BROWSER === "0") return false;
  return process.platform !== "linux" || !!process.env.DISPLAY || !!process.env.WAYLAND_DISPLAY;
}

async function browser(kind: Kind = "headless"): Promise<Browser> {
  if (!browsers[kind]) {
    const started = (async () => {
      let pw: { chromium: { launch(o: object): Promise<Browser> } };
      try {
        pw = (await import("playwright" as string)) as typeof pw;
      } catch {
        const { createRequire } = await import("node:module");
        pw = createRequire(import.meta.url)("playwright");
      }
      const exe = process.env.RATTLECRAWL_CHROMIUM;
      // In fallback mode the proxy is set per page (see render), not here.
      const proxy = proxyMode() === "always" ? browserProxy() : null;
      return pw.chromium.launch({
        ...(exe ? { executablePath: exe, args: ["--no-sandbox"] } : kind === "full" ? { channel: "chromium" } : {}),
        ...(kind === "full" ? { headless: false } : {}),
        ...(proxy ? { proxy } : {}),
      });
    })();
    browsers[kind] = started;
    started.catch(() => delete browsers[kind]);
  }
  return browsers[kind]!;
}

export async function closeBrowser(): Promise<void> {
  for (const kind of Object.keys(browsers) as Kind[]) {
    const b = await browsers[kind]!.catch(() => null);
    delete browsers[kind];
    await b?.close();
  }
}

/** Whether Playwright can be loaded, without starting a browser. */
export async function browserInstalled(): Promise<boolean> {
  try {
    await import("playwright" as string);
    return true;
  } catch {
    try {
      const { createRequire } = await import("node:module");
      createRequire(import.meta.url).resolve("playwright");
      return true;
    } catch {
      return false;
    }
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
  const b = await browser(opts.fullBrowser ? "full" : "headless");
  const pageProxy = proxyMode() === "fallback" && opts.via === "proxy" ? browserProxy() : null;
  const context = await b.newContext({
    ...(pageProxy ? { proxy: pageProxy } : {}),
    ...(opts.browserUserAgent ? {} : { userAgent: USER_AGENT }),
    viewport: opts.mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    isMobile: !!opts.mobile,
    extraHTTPHeaders: opts.headers,
    ...(opts.storageState ? { storageState: opts.storageState } : {}),
    ...(opts.locale ? { locale: opts.locale } : {}),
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
    const network: NetworkCapture[] = [];
    const pending: Promise<void>[] = [];
    if (opts.networkUrls?.length) {
      const res = opts.networkUrls.slice(0, 10).map(globToRegExp);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      page.on("response", (r: any) => {
        if (network.length >= MAX_NETWORK_ENTRIES || !res.some((re) => re.test(r.url()))) return;
        const entry: NetworkCapture = { url: r.url(), method: r.request().method(), status: r.status(), contentType: r.headers()["content-type"] ?? "" };
        network.push(entry);
        if (/json|text|xml|javascript|graphql/i.test(entry.contentType)) {
          pending.push(
            r.body().then(
              (b: Buffer) => {
                entry.truncated = b.length > MAX_NETWORK_BODY;
                entry.body = b.subarray(0, MAX_NETWORK_BODY).toString("utf8");
              },
              () => {},
            ),
          );
        }
      });
    }
    const timeout = opts.timeoutMs ?? 30_000;
    // The waits below share the one budget, so a page that never settles
    // cannot take several times the timeout.
    const deadline = Date.now() + timeout;
    const left = () => Math.max(0, deadline - Date.now());
    const response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout });
    mainResponse ??= response;
    await page.waitForLoadState("networkidle", { timeout: Math.max(500, Math.min(left(), 10_000)) }).catch(() => {});
    // A JavaScript bot check (such as Cloudflare's "Just a moment...") runs in
    // the page and then reloads it. Give it time to finish.
    for (let waited = 0; waited < 15_000 && left() > 1000; waited += 1000) {
      const html = await page.content().catch(() => "");
      if (!detectBlock(mainResponse?.status() ?? 200, {}, html)) break;
      await page.waitForNavigation({ timeout: 1000, waitUntil: "domcontentloaded" }).catch(() => null);
    }
    if (opts.waitFor) await page.waitForTimeout(opts.waitFor);
    const actionScreenshots: string[] = [];
    const actionResults: unknown[] = [];
    const actionScrapes: { url: string; html: string }[] = [];
    const actionPdfs: string[] = [];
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
        case "scrape":
          actionScrapes.push({ url: page.url(), html: await page.content() });
          break;
        case "pdf": {
          const pdf: Buffer = await page.pdf({ landscape: !!a.landscape, format: a.format ?? "Letter", printBackground: true });
          actionPdfs.push("data:application/pdf;base64," + pdf.toString("base64"));
          break;
        }
      }
    }
    let screenshot: string | undefined;
    if (opts.screenshot) {
      const png: Buffer = await page.screenshot({ fullPage: !!opts.fullPage });
      screenshot = "data:image/png;base64," + png.toString("base64");
    }
    await Promise.all(pending);
    // After a bot check reloads the page, the new document can still be
    // empty when it is read (seen under load). Give it up to 5 s to fill.
    const bodyText = () => page.evaluate("document.body ? document.body.innerText.trim().length : 0").catch(() => 0) as Promise<number>;
    for (let i = 0; i < 5 && !(await bodyText()); i++) {
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      await page.waitForTimeout(1000);
    }
    const brandStyles: BrandStyles | undefined = opts.brandStyles ? await page.evaluate(BRAND_STYLES_SCRIPT).catch(() => undefined) : undefined;
    return {
      url: page.url(),
      status: mainResponse?.status() ?? 200,
      html: await page.content(),
      screenshot,
      actionScreenshots,
      actionResults,
      actionScrapes,
      actionPdfs,
      ...(opts.returnStorageState ? { storageState: (await context.storageState()) as StorageState } : {}),
      ...(opts.networkUrls?.length ? { network } : {}),
      ...(brandStyles ? { brandStyles } : {}),
    };
  } finally {
    await context.close();
  }
}
