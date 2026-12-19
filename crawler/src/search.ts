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
  const results = parseDuckDuckGo(r.text, limit);
  // DuckDuckGo answers automated clients it will not serve with HTTP 202 and
  // a check page that has no results. Say so, rather than "no results".
  if (!results.length && (r.status === 202 || /anomaly-modal|challenge-form/i.test(r.text))) {
    throw new Error("DuckDuckGo refused this automated search (it served a bot check). Keyless search is best effort; set BRAVE_API_KEY or SEARXNG_URL for a search provider that allows it.");
  }
  return results;
}

// Image search, in Firecrawl v2's shape (sources: ["images"]).
export interface ImageResult {
  title: string;
  imageUrl: string;
  url: string;
  imageWidth?: number;
  imageHeight?: number;
  thumbnailUrl?: string;
  position: number;
}

const httpUrl = (u: unknown): string | undefined => (typeof u === "string" && /^https?:\/\//i.test(u) ? u : undefined);

async function braveImages(query: string, limit: number, o: SearchOptions): Promise<ImageResult[]> {
  const u = new URL(process.env.RATTLECRAWL_BRAVE_IMAGES_URL ?? "https://api.search.brave.com/res/v1/images/search");
  u.searchParams.set("q", query);
  u.searchParams.set("count", String(Math.min(limit, 100)));
  if (o.country) u.searchParams.set("country", o.country);
  if (o.lang) u.searchParams.set("search_lang", o.lang);
  const r = await fetchUrl(u.href, { headers: { accept: "application/json", "x-subscription-token": process.env.BRAVE_API_KEY! } });
  if (r.status >= 400) throw new Error(`Brave image search failed: HTTP ${r.status}`);
  const j = JSON.parse(r.text) as { results?: { title?: string; url?: string; properties?: { url?: string; width?: number; height?: number }; thumbnail?: { src?: string } }[] };
  return (j.results ?? []).flatMap((x) => {
    const imageUrl = httpUrl(x.properties?.url);
    const url = httpUrl(x.url);
    return imageUrl && url ? [{ title: x.title ?? "", imageUrl, url, imageWidth: x.properties?.width, imageHeight: x.properties?.height, thumbnailUrl: httpUrl(x.thumbnail?.src), position: 0 }] : [];
  });
}

async function searxngImages(query: string, o: SearchOptions): Promise<ImageResult[]> {
  const u = new URL("/search", process.env.SEARXNG_URL);
  u.searchParams.set("q", query);
  u.searchParams.set("format", "json");
  u.searchParams.set("categories", "images");
  if (o.lang) u.searchParams.set("language", o.lang);
  const r = await fetchUrl(u.href, { headers: { accept: "application/json" } });
  if (r.status >= 400) throw new Error(`SearXNG image search failed: HTTP ${r.status}`);
  const j = JSON.parse(r.text) as { results?: { title?: string; url?: string; img_src?: string; thumbnail_src?: string; resolution?: string }[] };
  return (j.results ?? []).flatMap((x) => {
    const imageUrl = httpUrl(x.img_src);
    const url = httpUrl(x.url);
    const res = /^(\d+)\s*[x×]\s*(\d+)$/.exec(x.resolution ?? "");
    return imageUrl && url ? [{ title: x.title ?? "", imageUrl, url, imageWidth: res ? Number(res[1]) : undefined, imageHeight: res ? Number(res[2]) : undefined, thumbnailUrl: httpUrl(x.thumbnail_src), position: 0 }] : [];
  });
}

async function duckduckgoImages(query: string): Promise<ImageResult[]> {
  // DuckDuckGo's image results need a per-query token from its search page.
  const page = new URL("https://duckduckgo.com/");
  page.searchParams.set("q", query);
  page.searchParams.set("iax", "images");
  page.searchParams.set("ia", "images");
  const p = await fetchUrl(page.href);
  const vqd = /vqd=["']?([\d-]+)/.exec(p.text)?.[1];
  if (!vqd) throw new Error("DuckDuckGo image search is unavailable; set BRAVE_API_KEY or SEARXNG_URL");
  const u = new URL("https://duckduckgo.com/i.js");
  u.searchParams.set("q", query);
  u.searchParams.set("vqd", vqd);
  u.searchParams.set("o", "json");
  u.searchParams.set("l", "us-en");
  const r = await fetchUrl(u.href, { headers: { accept: "application/json", referer: "https://duckduckgo.com/" } });
  if (r.status >= 400) throw new Error(`DuckDuckGo image search failed: HTTP ${r.status}`);
  const j = JSON.parse(r.text) as { results?: { title?: string; image?: string; url?: string; thumbnail?: string; width?: number; height?: number }[] };
  return (j.results ?? []).flatMap((x) => {
    const imageUrl = httpUrl(x.image);
    const url = httpUrl(x.url);
    return imageUrl && url ? [{ title: x.title ?? "", imageUrl, url, imageWidth: x.width, imageHeight: x.height, thumbnailUrl: httpUrl(x.thumbnail), position: 0 }] : [];
  });
}

export async function searchImages(query: string, opts: SearchOptions = {}): Promise<ImageResult[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? 10, 100));
  const provider = searchProvider();
  const found = provider === "brave" ? await braveImages(query, limit, opts) : provider === "searxng" ? await searxngImages(query, opts) : await duckduckgoImages(query);
  return found.slice(0, limit).map((x, i) => ({ ...x, position: i + 1 }));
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
