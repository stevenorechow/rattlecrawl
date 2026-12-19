// Breadth-first site crawl: same site by default, robots.txt honoured,
// include/exclude path patterns, depth and page limits, bounded concurrency.

import { normalizeUrl } from "./fetch.js";
import { extractLinks } from "./meta.js";
import { sameSite, sitemapUrls } from "./map.js";
import { allowedByRobots, robotsFor } from "./robots.js";
import { CreditsExhausted } from "./accounts.js";
import { normalizeOptions, scrape, type ScrapeDocument, type ScrapeOptions } from "./scrape.js";

export interface CrawlOptions {
  limit?: number;
  maxDepth?: number;
  includePaths?: string[];
  excludePaths?: string[];
  allowSubdomains?: boolean;
  allowExternalLinks?: boolean;
  ignoreRobotsTxt?: boolean;
  ignoreQueryParameters?: boolean;
  sitemap?: "include" | "skip";
  concurrency?: number;
  delayMs?: number;
  scrapeOptions?: ScrapeOptions;
  signal?: AbortSignal;
  onDocument?: (doc: ScrapeDocument) => void;
  onError?: (url: string, error: string) => void;
  onDiscovered?: (total: number) => void;
}

function compile(patterns: string[] | undefined): RegExp[] {
  return (patterns ?? []).map((p) => new RegExp(p));
}

export function canonical(u: URL, ignoreQuery: boolean): string {
  const c = new URL(u.href);
  c.hash = "";
  if (ignoreQuery) c.search = "";
  if (c.pathname !== "/" && c.pathname.endsWith("/")) c.pathname = c.pathname.slice(0, -1);
  return c.href;
}

const SKIP_EXT = /\.(png|jpe?g|gif|webp|svg|ico|css|js|mjs|zip|gz|tgz|rar|7z|mp[34]|m4a|wav|avi|mov|webm|woff2?|ttf|eot|exe|dmg|iso|pdf)$/i;

export async function crawl(input: string, opts: CrawlOptions = {}): Promise<ScrapeDocument[]> {
  const root = normalizeUrl(input);
  const limit = opts.limit ?? 100;
  const maxDepth = opts.maxDepth ?? 10;
  const include = compile(opts.includePaths);
  const exclude = compile(opts.excludePaths);
  const concurrency = Math.max(1, Math.min(opts.concurrency ?? 4, 16));
  const ignoreQuery = !!opts.ignoreQueryParameters;
  const robots = opts.ignoreRobotsTxt ? null : await robotsFor(root.origin);
  const delayMs = opts.delayMs ?? Math.min((robots?.crawlDelay ?? 0) * 1000, 10_000);
  const seen = new Set<string>();
  const queue: { url: string; depth: number }[] = [];
  const docs: ScrapeDocument[] = [];

  const accept = (u: URL, isRoot: boolean): boolean => {
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (!opts.allowExternalLinks && !sameSite(u, root, !!opts.allowSubdomains)) return false;
    if (SKIP_EXT.test(u.pathname)) return false;
    if (isRoot) return true;
    const path = u.pathname + u.search;
    if (include.length && !include.some((r) => r.test(path))) return false;
    if (exclude.some((r) => r.test(path))) return false;
    return true;
  };
  const enqueue = (href: string, depth: number, isRoot = false) => {
    let u: URL;
    try {
      u = new URL(href);
    } catch {
      return;
    }
    const key = canonical(u, ignoreQuery);
    if (seen.has(key) || !accept(u, isRoot)) return;
    seen.add(key);
    queue.push({ url: key, depth });
    opts.onDiscovered?.(seen.size);
  };

  enqueue(root.href, 0, true);
  if (opts.sitemap !== "skip") {
    for (const u of await sitemapUrls(root.origin, limit * 4).catch(() => [])) {
      if (seen.size >= limit * 4) break;
      enqueue(u, 1);
    }
  }

  let started = 0;
  let lastStart = 0;
  const worker = async () => {
    while (started < limit && !opts.signal?.aborted) {
      const next = queue.shift();
      if (!next) {
        // Other workers may still add links; wait briefly before giving up.
        if (active === 0) return;
        await new Promise((r) => setTimeout(r, 50));
        continue;
      }
      if (robots && !(await allowedByRobots(next.url))) continue;
      if (delayMs) {
        const wait = lastStart + delayMs - Date.now();
        lastStart = Math.max(Date.now(), lastStart + delayMs);
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      }
      started++;
      active++;
      try {
        const asked = normalizeOptions(opts.scrapeOptions ?? {}).formats;
        const doc = await scrape(next.url, { ...opts.scrapeOptions, formats: [...(opts.scrapeOptions?.formats ?? ["markdown"]), "links"] });
        const links = doc.links ?? [];
        if (!asked.has("links")) delete doc.links;
        docs.push(doc);
        opts.onDocument?.(doc);
        if (next.depth < maxDepth && (doc.metadata.statusCode ?? 0) < 400) {
          for (const l of links) enqueue(l, next.depth + 1);
        }
      } catch (e) {
        if (e instanceof CreditsExhausted) throw e; // ends the crawl; pages so far are kept
        opts.onError?.(next.url, (e as Error).message);
      } finally {
        active--;
      }
    }
  };
  let active = 0;
  await Promise.all(Array.from({ length: concurrency }, worker));
  return docs;
}

// Re-exported for callers that only need link extraction from crawled HTML.
export { extractLinks };
