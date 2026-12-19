// Multi-source research: search, scrape the results, then have Claude answer
// the question from those pages with numbered citations. Also hosts the
// multi-URL structured extraction (Firecrawl's /extract).

import { crawl } from "./crawl.js";
import { extractJson, synthesize } from "./llm.js";
import { scrape } from "./scrape.js";
import { search } from "./search.js";

export interface ResearchResult {
  answer: string;
  sources: { n: number; url: string; title?: string }[];
  model: string;
}

export async function research(question: string, opts: { maxSources?: number } = {}): Promise<ResearchResult> {
  const hits = await search(question, { limit: opts.maxSources ?? 6, scrapeOptions: { formats: ["markdown"] } });
  const pages = hits.filter((h) => h.markdown && h.markdown.length > 200).map((h) => ({ url: h.metadata?.url ?? h.url, markdown: h.markdown!, title: h.title }));
  if (!pages.length) throw new Error("no readable sources found for this question");
  const { answer, model } = await synthesize(question, pages);
  return { answer, model, sources: pages.map((p, i) => ({ n: i + 1, url: p.url, title: p.title })) };
}

export interface ExtractOptions {
  prompt?: string;
  schema?: Record<string, unknown>;
  enableWebSearch?: boolean;
}

// URLs ending in /* are crawled (up to 20 pages each); others are scraped.
export async function extractFromUrls(urls: string[], opts: ExtractOptions): Promise<{ data: unknown; sources: string[] }> {
  const pages: { url: string; markdown: string }[] = [];
  for (const u of urls.slice(0, 20)) {
    if (u.endsWith("/*")) {
      const docs = await crawl(u.slice(0, -2), { limit: 20, maxDepth: 2 });
      for (const d of docs) if (d.markdown) pages.push({ url: d.metadata.url, markdown: d.markdown });
    } else {
      const d = await scrape(u, { formats: ["markdown"] });
      pages.push({ url: d.metadata.url, markdown: d.markdown ?? "" });
    }
  }
  if (opts.enableWebSearch && opts.prompt) {
    const hits = await search(opts.prompt, { limit: 3, scrapeOptions: { formats: ["markdown"] } });
    for (const h of hits) if (h.markdown) pages.push({ url: h.url, markdown: h.markdown });
  }
  const { data } = await extractJson({ pages, schema: opts.schema, prompt: opts.prompt });
  return { data, sources: pages.map((p) => p.url) };
}
