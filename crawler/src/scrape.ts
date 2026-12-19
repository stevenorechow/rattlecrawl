// One URL in, the formats asked for out, in the shape of Firecrawl's v1
// scrape response so existing clients work unchanged.

import { detectBlock, type BlockInfo } from "./block.js";
import { extractBrand, type Brand } from "./brand.js";
import { trackChange, type ChangeResult } from "./changes.js";
import { FetchError, fetchUrl, proxyMode, type Via } from "./fetch.js";
import { toMarkdown, type Engine } from "./extract.js";
import { extractJson, summarize } from "./llm.js";
import { extractImages, extractLinks, extractMeta } from "./meta.js";
import { reserveCredits } from "./accounts.js";
import { cacheGet, cacheKey, cachePut } from "./cache.js";
import { extractEmails, extractPhoneNumbers, filterTags, parseWithRules, removeBase64Images, type ParseRules } from "./extras.js";
import { officeKind, officeToMarkdown } from "./office.js";
import { checkProfileName, loadProfile, saveProfile, type ProfileOption } from "./profiles.js";
import { browserInstalled, fullBrowserEnabled, render, renderAvailable, type Action, type BrandStyles, type NetworkCapture } from "./render.js";
import { captionsToText, enrichPage, pickCaptions, restoreTitle, type ProductInfo, type VideoInfo } from "./enrich.js";
import { siteRequestUrl, redditThread } from "./sites.js";

export type Format =
  | "markdown" | "html" | "rawHtml" | "links" | "images" | "screenshot" | "screenshot@fullPage"
  | "json" | "summary" | "changeTracking" | "branding"
  | "emails" | "phoneNumbers" | "parse" | "network" | "file";

/** A format as Firecrawl's v2 API sends it: a name, or an object with a type and its options. */
export type FormatInput = Format | ({ type: string } & Record<string, unknown>);

export interface ScrapeOptions {
  formats?: FormatInput[];
  onlyMainContent?: boolean;
  waitFor?: number;
  timeout?: number;
  mobile?: boolean;
  headers?: Record<string, string>;
  actions?: Action[];
  render?: "auto" | "always" | "never";
  jsonOptions?: { schema?: Record<string, unknown>; prompt?: string };
  changeTrackingOptions?: { tag?: string };
  summaryLength?: "short" | "medium" | "long";
  /** CSS selectors to keep (only these) and to drop before conversion. */
  includeTags?: string[];
  excludeTags?: string[];
  /** Languages set Accept-Language and the browser locale. A country needs a proxy there (RATTLECRAWL_PROXY). */
  location?: { country?: string; languages?: string[] };
  /** Accept a cached scrape up to this many milliseconds old. Default 0: always fetch. */
  maxAge?: number;
  storeInCache?: boolean;
  /** Accepted for Firecrawl compatibility. The HTML converter never emits data: URLs, so they are always removed from HTML pages. */
  removeBase64Images?: boolean;
  parseOptions?: { rules: ParseRules };
  networkOptions?: { urls: string[] };
  profile?: ProfileOption;
  /** Fetch and append a YouTube video's captions. Default true. */
  transcript?: boolean;
}

export interface ScrapeMetadata {
  title?: string;
  description?: string;
  language?: string;
  sourceURL: string;
  url: string;
  statusCode: number;
  contentType: string;
  canonical?: string;
  ogImage?: string;
  ogTitle?: string;
  ogDescription?: string;
  ogSiteName?: string;
  favicon?: string;
  rendered: boolean;
  engine: Engine | "none";
  extractMs: number;
  fallbackReason?: string;
  error?: string;
  /** Set when the site served a bot check or block page instead of the content. */
  blocked?: BlockInfo;
  /** How the page was finally obtained when the first try was blocked. */
  unblockedBy?: "browser" | "full-browser";
  /** With RATTLECRAWL_PROXY_MODE=fallback: whether the page came directly or through the proxy. */
  route?: Via;
  cacheState?: "hit" | "miss";
  cachedAt?: string;
  /** Set when the content came from the site's own data endpoint rather than its HTML; the extractor did not run. */
  source?: "reddit-json";
  /**
   * Sections added to the Markdown by TypeScript after the extractor ran: the
   * page's <h1> when main-content extraction left it out, and data from JSON-LD
   * or the site's player data. They are outside the proof that covers the
   * extractor.
   */
  appended?: ("title" | "product" | "video" | "transcript")[];
}

export interface ScrapeDocument {
  markdown?: string;
  html?: string;
  rawHtml?: string;
  links?: string[];
  images?: string[];
  screenshot?: string;
  actions?: { screenshots: string[]; javascriptReturns: unknown[]; scrapes: { url: string; html: string }[]; pdfs: string[] };
  emails?: string[];
  phoneNumbers?: string[];
  parse?: Record<string, unknown>;
  network?: NetworkCapture[];
  file?: { contentType: string; size: number; base64: string };
  json?: unknown;
  summary?: string;
  changeTracking?: ChangeResult;
  branding?: Brand;
  /** Product facts from the page's JSON-LD; rating is null when the page states none. */
  product?: ProductInfo;
  /** YouTube video details and caption tracks. */
  video?: VideoInfo & { transcript?: string };
  warning?: string;
  metadata: ScrapeMetadata;
}

// PDF text through pdf.js (unpdf), one section per page.
async function pdfToMarkdown(data: Uint8Array): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(data));
  const { text } = await extractText(pdf, { mergePages: false });
  const pages = (text as string[]).map((t) => t.replace(/[ \t]+\n/g, "\n").trim());
  return pages.length === 1 ? pages[0] + "\n" : pages.map((t, i) => `## Page ${i + 1}\n\n${t}`).join("\n\n") + "\n";
}

function cleanHtml(raw: string): string {
  return raw
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/\s(on\w+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
}

function textLength(markdown: string): number {
  return markdown.replace(/!?\[[^\]]*\]\([^)]*\)/g, " ").replace(/[#>*_`|\-\s]+/g, " ").trim().length;
}

function looksLikeAppShell(html: string, markdown: string): boolean {
  const text = textLength(markdown);
  if (text >= 300 || !/<script\b/i.test(html)) return false;
  const appRoot = /<div[^>]+id=["'](root|app|__next|__nuxt|svelte)["']/i.test(html);
  const needsJs = /<noscript[^>]*>[^<]*(enable|requires?|need) javascript/i.test(html);
  return appRoot || needsJs || text < 40;
}

// Firecrawl v2 sends formats as objects ({ type: "json", schema }); fold
// their options into the v1 fields this module reads.
export function normalizeOptions(input: ScrapeOptions): { opts: ScrapeOptions; formats: Set<Format> } {
  const opts: ScrapeOptions = { ...input };
  const formats = new Set<Format>();
  for (const f of input.formats?.length ? input.formats : ["markdown" as const]) {
    if (typeof f === "string") {
      formats.add(f);
      continue;
    }
    const { type, ...o } = f;
    if (type === "screenshot") formats.add(o.fullPage ? "screenshot@fullPage" : "screenshot");
    else formats.add(type as Format);
    if (type === "json") opts.jsonOptions = { ...opts.jsonOptions, ...(o as ScrapeOptions["jsonOptions"]) };
    if (type === "changeTracking") opts.changeTrackingOptions = { ...opts.changeTrackingOptions, ...(o as ScrapeOptions["changeTrackingOptions"]) };
    if (type === "parse" && o.rules) opts.parseOptions = { rules: o.rules as ParseRules };
    if (type === "network" && o.urls) opts.networkOptions = { urls: o.urls as string[] };
    if (type === "summary" && o.length) opts.summaryLength = o.length as ScrapeOptions["summaryLength"];
  }
  if (opts.profile) checkProfileName(opts.profile.name);
  if (formats.has("parse") && !opts.parseOptions?.rules) throw new FetchError('the "parse" format needs parseOptions.rules', "BAD_REQUEST");
  if (formats.has("network") && !opts.networkOptions?.urls?.length) throw new FetchError('the "network" format needs networkOptions.urls', "BAD_REQUEST");
  return { opts, formats };
}

export async function scrape(url: string, input: ScrapeOptions = {}): Promise<ScrapeDocument> {
  const { opts, formats } = normalizeOptions(input);
  const live = !!opts.actions?.length || formats.has("changeTracking") || !!opts.profile;
  const { maxAge: _m, storeInCache: _s, ...keyed } = opts;
  const key = cacheKey(url, { ...keyed, formats: [...formats].sort() });
  if (!live && opts.maxAge && opts.maxAge > 0) {
    const hit = cacheGet<ScrapeDocument>(key, opts.maxAge);
    if (hit) return { ...hit.value, metadata: { ...hit.value.metadata, cacheState: "hit", cachedAt: new Date(hit.at).toISOString() } };
  }
  const refund = reserveCredits(1);
  let doc: ScrapeDocument;
  try {
    doc = await scrapeLive(url, opts, formats);
  } catch (e) {
    refund();
    throw e;
  }
  if (!live && opts.storeInCache !== false && doc.metadata.statusCode < 400 && !doc.metadata.blocked) cachePut(key, doc);
  if (opts.maxAge) doc.metadata.cacheState = "miss";
  return doc;
}

const TRANSCRIPT_ROWS = `[...document.querySelectorAll("transcript-segment-view-model, ytd-transcript-segment-renderer")].map((row) => {
  const time = row.querySelector(".ytwTranscriptSegmentViewModelTimestamp, .segment-timestamp");
  const text = row.querySelector("span[role=text], .segment-text");
  return [time ? time.textContent.trim() : "", text ? text.textContent.replace(/\\s+/g, " ").trim() : ""];
})`;

/** A YouTube video's transcript, read from the panel the page opens for "Show transcript". Empty if the video has none. */
async function panelTranscript(url: string, o: { timeoutMs: number; via?: Via; locale?: string; headers?: Record<string, string> }): Promise<string> {
  const stepMs = Math.max(2_000, Math.min(8_000, Math.floor(o.timeoutMs / 4)));
  const r = await render(url, {
    browserUserAgent: true,
    timeoutMs: stepMs,
    via: o.via,
    locale: o.locale,
    headers: o.headers,
    actions: [
      { type: "click", selector: "#description-inline-expander #expand, tp-yt-paper-button#expand" },
      { type: "click", selector: 'ytd-video-description-transcript-section-renderer button, button[aria-label="Show transcript"]' },
      { type: "wait", selector: "transcript-segment-view-model, ytd-transcript-segment-renderer" },
      { type: "wait", milliseconds: 1200 },
      { type: "executeJavascript", script: TRANSCRIPT_ROWS },
    ],
  });
  const rows = (r.actionResults.at(-1) ?? []) as [string, string][];
  return rows.filter(([, text]) => text).map(([time, text]) => (time ? `[${time}] ${text}` : text)).join("\n");
}

interface HostHint { plainTimedOut?: boolean; fullBrowser?: boolean; at?: number }
const hostHints = new Map<string, HostHint>();
const HOST_HINT_MS = 15 * 60_000;
function hostHint(host: string): HostHint | undefined {
  const h = hostHints.get(host);
  if (h && Date.now() - (h.at ?? 0) > HOST_HINT_MS) {
    hostHints.delete(host);
    return undefined;
  }
  return h;
}

function wantsBrowserFor(opts: ScrapeOptions, formats: Set<Format>): boolean {
  return opts.render === "always" || !!opts.actions?.length || formats.has("screenshot") || formats.has("screenshot@fullPage") || !!opts.mobile ||
    !!opts.profile || formats.has("network");
}

async function scrapeLive(url: string, opts: ScrapeOptions, formats: Set<Format>): Promise<ScrapeDocument> {
  const mainOnly = opts.includeTags?.length ? false : (opts.onlyMainContent ?? true);
  const profile = opts.profile ? loadProfile(opts.profile.name) : undefined;
  if (opts.profile && !profile && !opts.profile.saveChanges) throw new FetchError(`no saved profile named "${opts.profile.name}"`, "BAD_REQUEST");
  const languages = opts.location?.languages?.filter((l) => /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(l)) ?? [];
  const headers = languages.length
    ? { "accept-language": languages.map((l, i) => (i ? `${l};q=${Math.max(0.1, 1 - i * 0.1).toFixed(1)}` : l)).join(", "), ...opts.headers }
    : opts.headers;
  const wantsBrowser = wantsBrowserFor(opts, formats);
  let html = "";
  let finalUrl = url;
  let status = 0;
  let contentType = "text/html";
  let rendered = false;
  let bytes: Uint8Array | undefined;
  let screenshot: string | undefined;
  let actions: ScrapeDocument["actions"];
  let network: NetworkCapture[] | undefined;
  let truncated = false;
  let brandStyles: BrandStyles | undefined;
  const warnings: string[] = [];
  if (opts.location?.country && !process.env.RATTLECRAWL_PROXY) warnings.push("location.country has no effect without a proxy in that country (RATTLECRAWL_PROXY)");

  // Reddit threads: the post and its comment tree from Reddit's JSON, when
  // only text formats are asked for. Falls through to the page on failure.
  const textOnly = [...formats].every((f) => f === "markdown" || f === "summary" || f === "json");
  if (textOnly && !wantsBrowserFor(opts, formats)) {
    const thread = await redditThread(url, opts.timeout);
    if (thread) {
      const doc: ScrapeDocument = {
        metadata: { title: thread.title, sourceURL: url, url, statusCode: thread.status, contentType: "application/json", rendered: false, engine: "none", extractMs: 0, source: "reddit-json" },
      };
      if (formats.has("markdown")) doc.markdown = thread.markdown;
      const page = { url, markdown: thread.markdown };
      const llm: Promise<void>[] = [];
      if (formats.has("json")) llm.push(extractJson({ pages: [page], schema: opts.jsonOptions?.schema, prompt: opts.jsonOptions?.prompt }).then((r) => void (doc.json = r.data)));
      if (formats.has("summary")) llm.push(summarize(page, opts.summaryLength).then((x) => void (doc.summary = x)));
      await Promise.all(llm);
      return doc;
    }
  }

  let resHeaders: Record<string, string> = {};
  const target = siteRequestUrl(url);
  // In fallback mode, the route the page is being asked for by: direct first.
  let via: Via | undefined = proxyMode() === "fallback" ? "direct" : undefined;
  const doRender = async (browserUserAgent = false, timeoutMs = opts.timeout, fullBrowser = false) => {
    const r = await render(target, {
      browserUserAgent,
      via,
      fullBrowser,
      waitFor: opts.waitFor,
      timeoutMs,
      screenshot: formats.has("screenshot") || formats.has("screenshot@fullPage"),
      fullPage: formats.has("screenshot@fullPage"),
      actions: opts.actions,
      mobile: opts.mobile,
      headers,
      storageState: profile,
      returnStorageState: !!opts.profile?.saveChanges,
      locale: languages[0],
      networkUrls: formats.has("network") ? opts.networkOptions?.urls : undefined,
      brandStyles: formats.has("branding"),
    });
    brandStyles = r.brandStyles;
    if (opts.profile?.saveChanges && r.storageState) saveProfile(opts.profile.name, r.storageState);
    if (r.network) network = r.network;
    html = r.html;
    // Next.js replaces the page with its own error screen when the page's
    // scripts fail ("This page couldn't load"), still with HTTP 200.
    if (/<html[^>]*\bid=["']__next_error__["']/i.test(html.slice(0, 2000))) warnings.push("the page's own scripts failed in the browser, so the rendered page is the site's error screen");
    finalUrl = r.url;
    status = r.status;
    contentType = "text/html";
    rendered = true;
    screenshot = r.screenshot;
    if (opts.actions?.length) actions = { screenshots: r.actionScreenshots, javascriptReturns: r.actionResults, scrapes: r.actionScrapes, pdfs: r.actionPdfs };
  };

  // Assigned inside attempt(), so the type is asserted rather than narrowed.
  let blocked = null as BlockInfo | null;
  let unblockedBy: ScrapeMetadata["unblockedBy"];
  // One try at the page by the current route: plain HTTP, then the headless
  // browser if a bot check answered, then the full browser if that is on.
  // One budget for the whole scrape, however many steps it takes. A step is
  // skipped, with a warning, when too little of it is left.
  const budget = opts.timeout ?? 30_000;
  const scrapeDeadline = Date.now() + budget;
  let attemptDeadline = scrapeDeadline;
  const left = () => attemptDeadline - Date.now();
  const MIN_STEP_MS = 3_000;
  // What earlier scrapes in this process learned about the host, so that a
  // crawl does not pay for the same failed steps on every page.
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return "";
    }
  })();
  const hint = hostHint(host);
  const remember = (h: HostHint) => hostHints.set(host, { ...hostHints.get(host), ...h, at: Date.now() });
  const attempt = async (): Promise<void> => {
    html = "";
    finalUrl = url;
    status = 0;
    contentType = "text/html";
    rendered = false;
    bytes = undefined;
    truncated = false;
    resHeaders = {};
    unblockedBy = undefined;
    if (wantsBrowser && opts.render !== "never") {
      await doRender(false, Math.max(5_000, left()));
    } else {
      // With a browser available, plain HTTP gets half the time budget: some
      // sites hold connections from non-browser clients open without answering,
      // and the browser then gets the rest.
      const browserOk = opts.render !== "never" && (await browserInstalled());
      let res: Awaited<ReturnType<typeof fetchUrl>> | null = null;
      try {
        res = await fetchUrl(target, { timeoutMs: Math.max(5_000, browserOk ? Math.floor(left() / (hint?.plainTimedOut ? 6 : 2)) : left()), headers, via });
      } catch (e) {
        // Only a timeout: a refused connection or a DNS failure would fail in
        // the browser too.
        if (!(browserOk && e instanceof FetchError && e.code === "TIMEOUT" && (await renderAvailable()))) throw e;
        warnings.push("plain HTTP timed out; retried in a browser");
        remember({ plainTimedOut: true });
        try {
          if (hint?.fullBrowser && fullBrowserEnabled()) throw new Error("the headless browser failed on this site a moment ago");
          await doRender(true, Math.max(5_000, left()));
        } catch (e2) {
          // Some sites end the headless browser's connection outright
          // (net::ERR_HTTP2_PROTOCOL_ERROR) and answer the full browser.
          if (!fullBrowserEnabled() || left() < MIN_STEP_MS) throw e2;
          await doRender(true, left(), true);
          warnings.push("the headless browser's request failed; fetched in the full browser");
          unblockedBy = "full-browser";
          remember({ fullBrowser: true });
        }
      }
      if (res) {
        html = res.text;
        bytes = res.bytes;
        resHeaders = res.headers;
        finalUrl = res.url;
        status = res.status;
        contentType = res.contentType || "text/html";
        truncated = res.truncated;
        if (res.truncated) warnings.push("response truncated at 10 MB");
      }
    }

    blocked = /html/i.test(contentType) || /^\s*</.test(html.slice(0, 200)) ? detectBlock(status, resHeaders, html) : null;
    const outOfTime = (step: string) => {
      if (left() >= MIN_STEP_MS) return false;
      warnings.push(`${step} was skipped: the timeout (${budget} ms) was nearly spent`);
      return true;
    };
    // Skipped when the headless browser failed on this site a moment ago and the full browser is there to try.
    const straightToFull = !!hint?.fullBrowser && fullBrowserEnabled();
    if (blocked && !rendered && !straightToFull && opts.render !== "never" && (await renderAvailable()) && !outOfTime("the browser retry after a bot check")) {
      try {
        // Leave half for the full browser when that step is on.
        await doRender(true, fullBrowserEnabled() ? Math.max(MIN_STEP_MS, Math.floor(left() / 2)) : left());
        bytes = undefined;
        blocked = detectBlock(status, {}, html);
        if (!blocked) unblockedBy = "browser";
      } catch (e) {
        warnings.push(`browser retry after a bot check failed: ${(e as Error).message}`);
      }
    }
    if (blocked && opts.render !== "never" && fullBrowserEnabled() && !outOfTime("the full-browser retry")) {
      try {
        await doRender(true, left(), true);
        bytes = undefined;
        blocked = detectBlock(status, {}, html);
        if (!blocked) {
          unblockedBy = "full-browser";
          remember({ fullBrowser: true });
        }
      } catch (e) {
        warnings.push(`full-browser retry after a bot check failed: ${(e as Error).message.split("\n")[0]}`);
      }
    }
  };

  if (via !== "direct") {
    await attempt();
  } else {
    // Fallback mode: directly first. The proxy is used only when the direct
    // try met a bot check, a rate limit, a timeout or a network failure. A
    // plain refusal (401, 402, 403, 404) is the site's answer and stands.
    // The direct try gets half the budget, so the proxy is left the rest.
    let failure: unknown;
    attemptDeadline = Date.now() + Math.floor(budget / 2);
    try {
      await attempt();
    } catch (e) {
      if (e instanceof FetchError && e.code !== "TIMEOUT" && e.code !== "NETWORK") throw e;
      failure = e;
    }
    attemptDeadline = scrapeDeadline;
    if ((failure || blocked || status === 429) && left() < MIN_STEP_MS) {
      if (failure) throw failure;
      warnings.push(`the retry through the proxy was skipped: the timeout (${budget} ms) was nearly spent`);
    } else if (failure || blocked || status === 429) {
      const direct = { html, finalUrl, status, contentType, rendered, bytes, truncated, resHeaders, blocked, unblockedBy };
      const nWarnings = warnings.length;
      via = "proxy";
      try {
        await attempt();
        warnings.push(`the direct request ${failure ? "failed" : direct.blocked ? `met a bot check (${direct.blocked.reason})` : "was rate limited (HTTP 429)"}; asked again through the proxy`);
      } catch (e) {
        if (failure) throw failure;
        // The proxy could not do better: report the direct result.
        ({ html, finalUrl, status, contentType, rendered, bytes, truncated, resHeaders, blocked, unblockedBy } = direct);
        warnings.length = nWarnings;
        warnings.push(`the retry through the proxy failed: ${(e as Error).message.split("\n")[0]}`);
        via = "direct";
      }
    }
  }
  if (blocked) warnings.push(`the site served a bot check instead of the page (${blocked.reason}); rattlecrawl does not solve CAPTCHAs`);

  const office = !rendered && bytes ? officeKind(bytes, contentType) : null;
  const isPdf = !office && !rendered && !!bytes && (/application\/pdf/i.test(contentType) || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46));
  const isHtml = !isPdf && !office && (/html|xml/i.test(contentType) || /^\s*</.test(html.slice(0, 200)));
  let markdown: string;
  let product: ProductInfo | undefined;
  let video: ScrapeDocument["video"];
  let addedTitle = false;
  let engine: Engine | "none" = "none";
  let extractMs = 0;
  let fallbackReason: string | undefined;
  let docTitle: string | undefined;
  if (isHtml) {
    let meta0 = extractMeta(html, finalUrl);
    const tags = (h: string) => filterTags(h, opts.includeTags, opts.excludeTags);
    let ex = await toMarkdown(tags(html), meta0.base, mainOnly);
    if (!rendered && opts.render !== "never" && status < 400 && looksLikeAppShell(html, ex.markdown) && (await renderAvailable())) {
      try {
        await doRender();
        meta0 = extractMeta(html, finalUrl);
        ex = await toMarkdown(tags(html), meta0.base, mainOnly);
      } catch (e) {
        warnings.push(`browser render failed: ${(e as Error).message}`);
      }
    }
    const titled = mainOnly && !opts.includeTags?.length && !opts.excludeTags?.length ? restoreTitle(html, ex.markdown) : null;
    if (titled) addedTitle = true;
    const en = enrichPage(html, finalUrl, titled ?? ex.markdown);
    markdown = en.markdown;
    product = en.product;
    video = en.video;
    if (video?.captions.length && opts.transcript !== false) {
      const track = pickCaptions(video.captions, languages);
      try {
        const r = await fetchUrl(track!.url + "&fmt=json3", { timeoutMs: 10_000, maxBytes: 4 * 1024 * 1024, via });
        const text = r.status < 400 && r.text.trim() ? captionsToText(r.text) : "";
        if (text) {
          video = { ...video, transcript: text };
          markdown = markdown.replace(/\s*$/, "\n\n") + `### Transcript (${track!.language}${track!.auto ? ", automatic" : ""})\n\n${text}\n`;
        } else warnings.push(`captions for ${track!.language} came back empty (HTTP ${r.status})`);
      } catch (e) {
        warnings.push(`could not fetch captions: ${(e as Error).message}`);
      }
      // YouTube now answers the caption address with an empty body for most
      // clients. The page itself can still show the transcript: open its
      // "Show transcript" panel in the browser and read the rows.
      const remaining = scrapeDeadline - Date.now();
      if (!video.transcript && opts.render !== "never" && remaining >= 8_000 && (await renderAvailable())) {
        try {
          const text = await panelTranscript(finalUrl, { timeoutMs: remaining, via, locale: languages[0] ?? "en-US", headers });
          if (text) {
            video = { ...video, transcript: text };
            markdown = markdown.replace(/\s*$/, "\n\n") + `### Transcript (from the page's transcript panel)\n\n${text}\n`;
            // The empty caption download no longer matters.
            for (let i = warnings.length - 1; i >= 0; i--) if (/^(captions for|could not fetch captions)/.test(warnings[i])) warnings.splice(i, 1);
          }
        } catch (e) {
          warnings.push(`the page's transcript panel could not be read: ${(e as Error).message.split("\n")[0]}`);
        }
      }
    }
    engine = ex.engine;
    extractMs = ex.ms;
    fallbackReason = ex.fallbackReason;
  } else if (office) {
    if (truncated) throw new FetchError("document larger than 10 MB", "UNSUPPORTED_CONTENT", status);
    const t = performance.now();
    let r: ReturnType<typeof officeToMarkdown>;
    try {
      r = officeToMarkdown(bytes!, office);
    } catch (e) {
      throw new FetchError(`cannot read ${office} document: ${(e as Error).message}`, "UNSUPPORTED_CONTENT", status);
    }
    markdown = r.markdown;
    docTitle = r.title;
    extractMs = performance.now() - t;
  } else if (isPdf) {
    if (truncated) throw new FetchError("PDF larger than 10 MB", "UNSUPPORTED_CONTENT", status);
    const t = performance.now();
    markdown = await pdfToMarkdown(bytes!);
    extractMs = performance.now() - t;
  } else if (/json/i.test(contentType)) {
    markdown = "```json\n" + html + "\n```\n";
  } else if (/^text\//i.test(contentType)) {
    markdown = html;
  } else {
    throw new FetchError(`unsupported content type ${contentType}`, "UNSUPPORTED_CONTENT", status);
  }

  const meta = isHtml ? extractMeta(html, finalUrl) : { base: finalUrl } as ReturnType<typeof extractMeta>;
  const doc: ScrapeDocument = {
    metadata: {
      title: meta.title ?? docTitle,
      description: meta.description,
      language: meta.language,
      sourceURL: url,
      url: finalUrl,
      statusCode: status,
      contentType,
      canonical: meta.canonical,
      ogImage: meta.ogImage,
      ogTitle: meta.ogTitle,
      ogDescription: meta.ogDescription,
      ogSiteName: meta.ogSiteName,
      favicon: meta.favicon,
      rendered,
      engine,
      extractMs: Math.round(extractMs * 10) / 10,
      fallbackReason,
      ...(blocked ? { blocked } : {}),
      ...(unblockedBy ? { unblockedBy } : {}),
      ...(via ? { route: via } : {}),
      ...(product || video || addedTitle ? { appended: [...(addedTitle ? ["title" as const] : []), ...(product ? ["product" as const] : []), ...(video ? ["video" as const] : []), ...(video?.transcript ? ["transcript" as const] : [])] } : {}),
    },
  };
  if (status >= 400) doc.metadata.error = `HTTP ${status}`;
  if (blocked) doc.metadata.error = `blocked: ${blocked.reason}`;
  if (opts.removeBase64Images !== false) markdown = removeBase64Images(markdown);
  if (formats.has("markdown")) doc.markdown = markdown;
  if (formats.has("rawHtml")) doc.rawHtml = html;
  if (formats.has("html")) doc.html = cleanHtml(isHtml ? filterTags(html, opts.includeTags, opts.excludeTags) : html);
  if (formats.has("emails")) doc.emails = isHtml ? extractEmails(html) : [...new Set(markdown.match(/\b[\w.%+-]+@[\w.-]+\.[A-Za-z]{2,24}\b/g) ?? [])];
  if (formats.has("phoneNumbers")) doc.phoneNumbers = isHtml ? extractPhoneNumbers(html) : [];
  if (formats.has("parse") && opts.parseOptions) {
    if (!isHtml) throw new FetchError('the "parse" format needs an HTML page', "UNSUPPORTED_CONTENT", status);
    try {
      doc.parse = parseWithRules(html, opts.parseOptions.rules, meta.base);
    } catch (e) {
      throw new FetchError(`parse rules: ${(e as Error).message}`, "BAD_REQUEST", status);
    }
  }
  if (network) doc.network = network;
  if (formats.has("file")) {
    if (bytes && !rendered) doc.file = { contentType, size: bytes.length, base64: Buffer.from(bytes).toString("base64") };
    else warnings.push("the file format is not available for pages rendered in the browser");
  }
  if (formats.has("links")) doc.links = isHtml ? extractLinks(html, meta.base).map((l) => l.url) : [];
  if (formats.has("images")) doc.images = isHtml ? extractImages(html, meta.base) : [];
  if (product) doc.product = product;
  if (video) doc.video = video;
  if (screenshot) doc.screenshot = screenshot;
  if (actions) doc.actions = actions;
  // A bot check's page carries the challenge's look, not the site's.
  if (formats.has("branding") && isHtml && !blocked) {
    // Colours and the visible logo are read from the page as a browser draws
    // it. The rest comes from the HTML already fetched: a page whose scripts
    // fail in the browser (Costco's crashed here) still has a good title.
    if (!brandStyles && opts.render !== "never" && (await browserInstalled()) && (await renderAvailable())) {
      try {
        brandStyles = (await render(finalUrl, { brandStyles: true, timeoutMs: opts.timeout, headers, locale: languages[0], via })).brandStyles;
        if (!brandStyles) warnings.push("brand colours from stylesheets only; the page's styles could not be read in the browser");
      } catch (e) {
        warnings.push(`brand colours from stylesheets only; the browser failed: ${(e as Error).message}`);
      }
    }
    doc.branding = await extractBrand(html, finalUrl, true, brandStyles);
  }
  if (formats.has("changeTracking")) doc.changeTracking = await trackChange(finalUrl, markdown, opts.changeTrackingOptions?.tag);
  const page = { url: finalUrl, markdown };
  const llm: Promise<void>[] = [];
  if (formats.has("json")) {
    llm.push(extractJson({ pages: [page], schema: opts.jsonOptions?.schema, prompt: opts.jsonOptions?.prompt }).then((r) => void (doc.json = r.data)));
  }
  if (formats.has("summary")) llm.push(summarize(page, opts.summaryLength).then((s) => void (doc.summary = s)));
  await Promise.all(llm);
  if (isHtml && formats.has("markdown") && !(doc.markdown ?? "").trim()) warnings.push(`no text was found on the page${rendered ? " after rendering it" : ""}`);
  if (warnings.length) doc.warning = warnings.join("; ");
  return doc;
}

/** A site's brand, read from the page as a browser shows it when one is available. */
export async function scrapeBrand(url: string, opts: { timeout?: number } = {}): Promise<Brand> {
  const doc = await scrape(url, { formats: ["branding"], timeout: opts.timeout });
  if (!doc.branding) throw new FetchError(doc.warning ?? `no brand: ${url} is not an HTML page`, "BLOCKED", doc.metadata.statusCode);
  const warning = [doc.warning, doc.branding.warning].filter(Boolean).join("; ");
  return warning ? { ...doc.branding, warning } : doc.branding;
}
