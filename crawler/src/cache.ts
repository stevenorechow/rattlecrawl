// Scrape cache for Firecrawl's maxAge option: a request with maxAge > 0 may
// be answered from a scrape of the same URL and options made at most that
// many milliseconds ago. In memory, least recently used first out.

import { createHash } from "node:crypto";

interface Entry {
  at: number;
  value: unknown;
}

const MAX_ENTRIES = Number(process.env.RATTLECRAWL_CACHE_ENTRIES ?? 1000);
const entries = new Map<string, Entry>();

export function cacheKey(url: string, options: unknown): string {
  return createHash("sha256").update(url).update("\0").update(JSON.stringify(options ?? {})).digest("hex");
}

export function cacheGet<T>(key: string, maxAgeMs: number): { value: T; at: number } | null {
  const e = entries.get(key);
  if (!e || Date.now() - e.at > maxAgeMs) return null;
  entries.delete(key);
  entries.set(key, e);
  return { value: structuredClone(e.value) as T, at: e.at };
}

export function cachePut(key: string, value: unknown): void {
  entries.delete(key);
  entries.set(key, { at: Date.now(), value: structuredClone(value) });
  while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
}
