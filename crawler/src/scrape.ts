// One URL in, the formats asked for out, in the shape of Firecrawl's v1
// scrape response so existing clients work unchanged.

import { detectBlock, type BlockInfo } from "./block.js";
import { extractBrand, type Brand } from "./brand.js";
import { trackChange, type ChangeResult } from "./changes.js";
import { FetchError, fetchUrl } from "./fetch.js";
import { toMarkdown, type Engine } from "./extract.js";
import { extractJson, summarize } from "./llm.js";
import { extractImages, extractLinks, extractMeta } from "./meta.js";
import { officeKind, officeToMarkdown } from "./office.js";
import { render, renderAvailable, type Action } from "./render.js";

export type Format =
  | "markdown" | "html" | "rawHtml" | "links" | "images" | "screenshot" | "screenshot@fullPage"
  | "json" | "summary" | "changeTracking" | "branding";

export interface ScrapeOptions {
  formats?: Format[];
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
  unblockedBy?: "browser";
}

export interface ScrapeDocument {
  markdown?: string;
  html?: string;
  rawHtml?: string;
  links?: string[];
  images?: string[];
  screenshot?: string;
  actions?: { screenshots: string[]; javascriptReturns: unknown[] };
  json?: unknown;
  summary?: string;
  changeTracking?: ChangeResult;
  branding?: Brand;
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

export async function scrape(url: string, opts: ScrapeOptions = {}): Promise<ScrapeDocument> {
  const formats = new Set<Format>(opts.formats?.length ? opts.formats : ["markdown"]);
  const mainOnly = opts.onlyMainContent ?? true;
  const wantsBrowser =
    opts.render === "always" || !!opts.actions?.length || formats.has("screenshot") || formats.has("screenshot@fullPage") || !!opts.mobile;
  let html = "";
  let finalUrl = url;
  let status = 0;
  let contentType = "text/html";
  let rendered = false;
  let bytes: Uint8Array | undefined;
  let screenshot: string | undefined;
  let actions: ScrapeDocument["actions"];
  const warnings: string[] = [];

  let resHeaders: Record<string, string> = {};
  const doRender = async (browserUserAgent = false) => {
    const r = await render(url, {
      browserUserAgent,
      waitFor: opts.waitFor,
      timeoutMs: opts.timeout,
      screenshot: formats.has("screenshot") || formats.has("screenshot@fullPage"),
      fullPage: formats.has("screenshot@fullPage"),
      actions: opts.actions,
      mobile: opts.mobile,
      headers: opts.headers,
    });
    html = r.html;
    finalUrl = r.url;
    status = r.status;
    contentType = "text/html";
    rendered = true;
    screenshot = r.screenshot;
    if (opts.actions?.length) actions = { screenshots: r.actionScreenshots, javascriptReturns: r.actionResults };
  };

  if (wantsBrowser && opts.render !== "never") {
    await doRender();
  } else {
    const res = await fetchUrl(url, { timeoutMs: opts.timeout, headers: opts.headers });
    html = res.text;
    bytes = res.bytes;
    resHeaders = res.headers;
    finalUrl = res.url;
    status = res.status;
    contentType = res.contentType || "text/html";
    if (res.truncated) warnings.push("response truncated at 10 MB");
  }

  let blocked = /html/i.test(contentType) || /^\s*</.test(html.slice(0, 200)) ? detectBlock(status, resHeaders, html) : null;
  let unblockedBy: ScrapeMetadata["unblockedBy"];
  if (blocked && !rendered && opts.render !== "never" && (await renderAvailable())) {
    try {
      await doRender(true);
      bytes = undefined;
      blocked = detectBlock(status, {}, html);
      if (!blocked) unblockedBy = "browser";
    } catch (e) {
      warnings.push(`browser retry after a bot check failed: ${(e as Error).message}`);
    }
  }
  if (blocked) warnings.push(`the site served a bot check instead of the page (${blocked.reason}); rattlecrawl does not solve CAPTCHAs`);

  const office = !rendered && bytes ? officeKind(bytes, contentType) : null;
  const isPdf = !office && !rendered && !!bytes && (/application\/pdf/i.test(contentType) || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46));
  const isHtml = !isPdf && !office && (/html|xml/i.test(contentType) || /^\s*</.test(html.slice(0, 200)));
  let markdown: string;
  let engine: Engine | "none" = "none";
  let extractMs = 0;
  let fallbackReason: string | undefined;
  let docTitle: string | undefined;
  if (isHtml) {
    let meta0 = extractMeta(html, finalUrl);
    let ex = await toMarkdown(html, meta0.base, mainOnly);
    if (!rendered && opts.render !== "never" && status < 400 && looksLikeAppShell(html, ex.markdown) && (await renderAvailable())) {
      try {
        await doRender();
        meta0 = extractMeta(html, finalUrl);
        ex = await toMarkdown(html, meta0.base, mainOnly);
      } catch (e) {
        warnings.push(`browser render failed: ${(e as Error).message}`);
      }
    }
    markdown = ex.markdown;
    engine = ex.engine;
    extractMs = ex.ms;
    fallbackReason = ex.fallbackReason;
  } else if (office) {
    if (warnings.length) throw new FetchError("document larger than 10 MB", "UNSUPPORTED_CONTENT", status);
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
    if (warnings.length) throw new FetchError("PDF larger than 10 MB", "UNSUPPORTED_CONTENT", status);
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
    },
  };
  if (status >= 400) doc.metadata.error = `HTTP ${status}`;
  if (blocked) doc.metadata.error = `blocked: ${blocked.reason}`;
  if (formats.has("markdown")) doc.markdown = markdown;
  if (formats.has("rawHtml")) doc.rawHtml = html;
  if (formats.has("html")) doc.html = cleanHtml(html);
  if (formats.has("links")) doc.links = isHtml ? extractLinks(html, meta.base).map((l) => l.url) : [];
  if (formats.has("images")) doc.images = isHtml ? extractImages(html, meta.base) : [];
  if (screenshot) doc.screenshot = screenshot;
  if (actions) doc.actions = actions;
  if (formats.has("branding") && isHtml) doc.branding = await extractBrand(html, finalUrl);
  if (formats.has("changeTracking")) doc.changeTracking = await trackChange(finalUrl, markdown, opts.changeTrackingOptions?.tag);
  const page = { url: finalUrl, markdown };
  const llm: Promise<void>[] = [];
  if (formats.has("json")) {
    llm.push(extractJson({ pages: [page], schema: opts.jsonOptions?.schema, prompt: opts.jsonOptions?.prompt }).then((r) => void (doc.json = r.data)));
  }
  if (formats.has("summary")) llm.push(summarize(page, opts.summaryLength).then((s) => void (doc.summary = s)));
  await Promise.all(llm);
  if (warnings.length) doc.warning = warnings.join("; ");
  return doc;
}
