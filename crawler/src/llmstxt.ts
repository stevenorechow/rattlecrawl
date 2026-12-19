// llms.txt generation (https://llmstxt.org), as Firecrawl's /v1/llmstxt: map
// a site, scrape up to maxUrls pages, and write an llms.txt index (a title, a
// one-line summary and a link per page) and an llms-full.txt with every
// page's Markdown. Summaries come from the page's meta description or its
// first paragraph, so no model is needed.

import { mapSite } from "./map.js";
import { scrape, type ScrapeDocument } from "./scrape.js";
import { normalizeUrl } from "./fetch.js";

export interface LlmsTxt {
  llmstxt: string;
  llmsfulltxt?: string;
  pages: number;
}

function firstParagraph(markdown: string): string {
  for (const block of markdown.split(/\n{2,}/)) {
    const t = block.trim();
    if (!t || /^(#|!\[|\||```|>|- |\* |\d+\. )/.test(t)) continue;
    const plain = t.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, "").replace(/\s+/g, " ");
    if (plain.length < 30) continue;
    const sentence = /^(.{30,200}?[.!?])(\s|$)/.exec(plain)?.[1] ?? plain.slice(0, 200);
    return sentence.trim();
  }
  return "";
}

function line(d: ScrapeDocument): string {
  const title = (d.metadata.title ?? d.metadata.url).replace(/[[\]]/g, "").replace(/\s+/g, " ").trim();
  const summary = (d.metadata.description ?? firstParagraph(d.markdown ?? "")).replace(/\s+/g, " ").trim();
  return `- [${title}](${d.metadata.url})${summary ? `: ${summary}` : ""}`;
}

export async function generateLlmsTxt(
  input: string,
  opts: { maxUrls?: number; showFullText?: boolean; signal?: AbortSignal; onPage?: (n: number, total: number) => void } = {},
): Promise<LlmsTxt> {
  const root = normalizeUrl(input);
  const max = Math.max(1, Math.min(opts.maxUrls ?? 10, 500));
  const urls = [root.href, ...(await mapSite(root.href, { limit: max * 3 })).filter((u) => u !== root.href)].slice(0, max);
  const docs: ScrapeDocument[] = [];
  for (const u of urls) {
    if (opts.signal?.aborted) break;
    try {
      const d = await scrape(u, { formats: ["markdown"] });
      if (d.metadata.statusCode < 400 && !d.metadata.blocked && d.markdown?.trim()) docs.push(d);
    } catch {
      // Skip pages that cannot be read.
    }
    opts.onPage?.(docs.length, urls.length);
  }
  if (!docs.length) throw new Error(`no readable pages found at ${root.href}`);
  const home = docs[0];
  const siteName = (home.metadata.ogSiteName ?? home.metadata.title ?? root.hostname).replace(/\s+/g, " ").trim();
  const intro = (home.metadata.description ?? firstParagraph(home.markdown ?? "")).trim();
  const llmstxt = [`# ${siteName}`, intro ? `> ${intro}` : "", "## Pages", docs.map(line).join("\n")].filter(Boolean).join("\n\n") + "\n";
  const out: LlmsTxt = { llmstxt, pages: docs.length };
  if (opts.showFullText) {
    out.llmsfulltxt = docs.map((d) => `<|${d.metadata.url}|>\n# ${d.metadata.title ?? d.metadata.url}\n\n${d.markdown!.trim()}\n`).join("\n");
  }
  return out;
}
