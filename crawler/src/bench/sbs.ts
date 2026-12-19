// Side-by-side runner: puts saved raw HTML through rattlecrawl's HTML path
// (metadata, the extractor, page enrichment) without fetching anything, so its
// output can be compared with Firecrawl's and Webclaw's for the same pages.
//
//   node dist/bench/sbs.js DIR
//
// DIR holds one folder per page with raw.html and fc.meta.json (for the URL).
// Writes rc.md and rc.json into each folder.

import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { extractMeta, extractImages } from "../meta.js";
import { toMarkdown } from "../extract.js";
import { extractBrand } from "../brand.js";
import { enrichPage, restoreTitle } from "../enrich.js";

const dir = process.argv[2];
if (!dir) throw new Error("usage: sbs DIR");
for (const tag of readdirSync(dir).sort()) {
  const raw = join(dir, tag, "raw.html");
  if (!existsSync(raw)) continue;
  const html = readFileSync(raw, "utf8");
  const metaFile = join(dir, tag, "fc.meta.json");
  const url = existsSync(metaFile) ? (JSON.parse(readFileSync(metaFile, "utf8")).url as string) : readFileSync(join(dir, tag, "url.txt"), "utf8").trim();
  const meta = extractMeta(html, url);
  const t = performance.now();
  const ex = await toMarkdown(html, meta.base, true);
  const enriched = enrichPage(html, url, restoreTitle(html, ex.markdown) ?? ex.markdown);
  const ms = performance.now() - t;
  const brand = tag === "stripe" ? await extractBrand(html, url, false) : undefined;
  writeFileSync(join(dir, tag, "rc.md"), enriched.markdown);
  writeFileSync(join(dir, tag, "rc.json"), JSON.stringify({ url, engine: ex.engine, ms: Math.round(ms), title: meta.title, ogImage: meta.ogImage, product: enriched.product, video: enriched.video, images: extractImages(html, meta.base).length, brand }, null, 2));
  console.log(`${tag.padEnd(8)} ${ex.engine.padEnd(10)} ${String(enriched.markdown.length).padStart(7)} chars ${Math.round(ms)} ms`);
}
