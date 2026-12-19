// Web search through a configurable provider, optionally scraping each
// result. Providers, in order of preference:
//   BRAVE_API_KEY  -> Brave Search API
//   SEARXNG_URL    -> a SearXNG instance's JSON API
//   otherwise      -> DuckDuckGo's HTML endpoint (no key, best effort)

import { fetchUrl } from "./fetch.js";
import { decodeEntities } from "./meta.js";
import { scrape, type ScrapeDocument, type ScrapeOptions } from "./scrape.js";

export interface SearchResult {
  url: string;
  title: string;
  description: string;
}

export interface SearchOptions {
  limit?: number;
  lang?: string;
  country?: string;
  scrapeOptions?: ScrapeOptions;
}

async function brave(query: string, limit: number, o: SearchOptions): Promise<SearchResult[]> {
  const u = new URL(process.env.RATTLECRAWL_BRAVE_URL ?? "https://api.search.brave.com/res/v1/web/search");
  u.searchParams.set("q", query);
  u.searchParams.set("count", String(Math.min(limit, 20)));
  if (o.country) u.searchParams.set("country", o.country);
  if (o.lang) u.searchParams.set("search_lang", o.lang);
  const r = await fetchUrl(u.href, { headers: { accept: "application/json", "x-subscription-token": process.env.BRAVE_API_KEY! } });
  if (r.status >= 400) throw new Error(`Brave search failed: HTTP ${r.status}`);
  const j = JSON.parse(r.text) as { web?: { results?: { url: string; title: string; description?: string }[] } };
  return (j.web?.results ?? []).map((x) => ({ url: x.url, title: x.title, description: (x.description ?? "").replace(/<[^>]+>/g, "") }));
}

async function searxng(query: string, limit: number, o: SearchOptions): Promise<SearchResult[]> {
  const u = new URL("/search", process.env.SEARXNG_URL);
  u.searchParams.set("q", query);
  u.searchParams.set("format", "json");
  if (o.lang) u.searchParams.set("language", o.lang);
  const r = await fetchUrl(u.href, { headers: { accept: "application/json" } });
  if (r.status >= 400) throw new Error(`SearXNG search failed: HTTP ${r.status}`);
  const j = JSON.parse(r.text) as { results?: { url: string; title: string; content?: string }[] };
  return (j.results ?? []).slice(0, limit).map((x) => ({ url: x.url, title: x.title, description: x.content ?? "" }));
}

export function parseDuckDuckGo(html: string, limit: number): SearchResult[] {
  const out: SearchResult[] = [];
  const anchors = [...html.matchAll(/<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)];
  const strip = (s: string | undefined) => decodeEntities((s ?? "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
  for (let i = 0; i < anchors.length && out.length < limit; i++) {
    const m = anchors[i];
    let url = decodeEntities(m[1]);
    const redirect = /[?&]uddg=([^&]+)/.exec(url);
    if (redirect) url = decodeURIComponent(redirect[1]);
    if (url.startsWith("//")) url = "https:" + url;
    if (!/^https?:/.test(url) || /duckduckgo\.com\/y\.js/.test(url)) continue;
    const end = anchors[i + 1]?.index ?? html.length;
    const block = html.slice(m.index! + m[0].length, end);
    const snippet = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/.exec(block);
    out.push({ url, title: strip(m[2]), description: strip(snippet?.[1]) });
  }
  return out;
}

async function duckduckgo(query: string, limit: number): Promise<SearchResult[]> {
  const u = new URL("https://html.duckduckgo.com/html/");
  u.searchParams.set("q", query);
  const r = await fetchUrl(u.href);
  if (r.status >= 400) throw new Error(`DuckDuckGo search failed: HTTP ${r.status}`);
  return parseDuckDuckGo(r.text, limit);
}

export function searchProvider(): string {
  return process.env.BRAVE_API_KEY ? "brave" : process.env.SEARXNG_URL ? "searxng" : "duckduckgo";
}

export async function search(query: string, opts: SearchOptions = {}): Promise<(SearchResult & Partial<ScrapeDocument>)[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? 5, 50));
  const provider = searchProvider();
  const results =
    provider === "brave" ? await brave(query, limit, opts) : provider === "searxng" ? await searxng(query, limit, opts) : await duckduckgo(query, limit);
  if (!opts.scrapeOptions) return results;
  return Promise.all(
    results.map(async (r) => {
      try {
        return { ...r, ...(await scrape(r.url, opts.scrapeOptions)) };
      } catch (e) {
        return { ...r, warning: `scrape failed: ${(e as Error).message}` };
      }
    }),
  );
}
