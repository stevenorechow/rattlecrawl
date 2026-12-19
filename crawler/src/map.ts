// Site mapping: URLs from sitemaps (robots.txt Sitemap lines, /sitemap.xml,
// sitemap indexes, gzip) and from the start page's links.

import { gunzipSync } from "node:zlib";
import { fetchUrl, normalizeUrl } from "./fetch.js";
import { decodeEntities, extractLinks } from "./meta.js";
import { robotsFor } from "./robots.js";

export interface MapOptions {
  search?: string;
  limit?: number;
  includeSubdomains?: boolean;
  sitemap?: "include" | "only" | "skip";
  timeout?: number;
}

export function sameSite(u: URL, root: URL, includeSubdomains: boolean): boolean {
  const strip = (h: string) => h.replace(/^www\./, "");
  const host = strip(u.hostname), rootHost = strip(root.hostname);
  return host === rootHost || (includeSubdomains && host.endsWith("." + rootHost));
}

async function readSitemap(url: string, out: Set<string>, budget: { files: number; urls: number }): Promise<void> {
  if (budget.files-- <= 0 || out.size >= budget.urls) return;
  let text: string;
  try {
    const r = await fetchUrl(url, { timeoutMs: 15_000, maxBytes: 50 * 1024 * 1024 });
    if (r.status >= 400) return;
    text = r.bytes[0] === 0x1f && r.bytes[1] === 0x8b ? gunzipSync(r.bytes).toString("utf8") : r.text;
  } catch {
    return;
  }
  const locs = [...text.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((m) => decodeEntities(m[1]));
  if (/<sitemapindex\b/i.test(text)) {
    for (const loc of locs.slice(0, 50)) await readSitemap(loc, out, budget);
  } else {
    for (const loc of locs) {
      if (out.size >= budget.urls) break;
      out.add(loc);
    }
  }
}

export async function sitemapUrls(origin: string, maxUrls = 50_000): Promise<string[]> {
  const robots = await robotsFor(origin);
  const candidates = robots.sitemaps.length ? robots.sitemaps : [origin + "/sitemap.xml", origin + "/sitemap_index.xml"];
  const out = new Set<string>();
  const budget = { files: 60, urls: maxUrls };
  for (const c of candidates) await readSitemap(c, out, budget);
  return [...out];
}

export async function mapSite(input: string, opts: MapOptions = {}): Promise<string[]> {
  const root = normalizeUrl(input);
  const limit = opts.limit ?? 5000;
  const found = new Set<string>();
  const mode = opts.sitemap ?? "include";
  if (mode !== "skip") for (const u of await sitemapUrls(root.origin, limit * 4)) found.add(u);
  if (mode !== "only") {
    try {
      const r = await fetchUrl(root.href, { timeoutMs: opts.timeout ?? 20_000 });
      found.add(r.url);
      for (const l of extractLinks(r.text, r.url)) found.add(l.url);
    } catch {}
  }
  const terms = (opts.search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const results: { url: string; score: number }[] = [];
  for (const s of found) {
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      continue;
    }
    if (!sameSite(u, root, !!opts.includeSubdomains)) continue;
    const lower = u.href.toLowerCase();
    const score = terms.reduce((n, t) => n + (lower.includes(t) ? 1 : 0), 0);
    if (terms.length && score === 0) continue;
    results.push({ url: u.href, score });
  }
  results.sort((a, b) => b.score - a.score || a.url.length - b.url.length);
  return results.slice(0, limit).map((r) => r.url);
}
