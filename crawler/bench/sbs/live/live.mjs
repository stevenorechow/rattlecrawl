// Live run: every URL through rattlecrawl's own fetcher, 10 at a time.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const [, , urlsFile, outDir, scrapeMod] = process.argv;
const { scrape } = await import(scrapeMod);
const urls = Object.entries(JSON.parse(readFileSync(urlsFile, "utf8")));
const results = {};
let next = 0;
async function worker() {
  while (next < urls.length) {
    const [tag, url] = urls[next++];
    const t = Date.now();
    const dir = `${outDir}/${tag}`;
    mkdirSync(dir, { recursive: true });
    try {
      const formats = tag === "dev/stripe" ? ["markdown", "branding"] : ["markdown"];
      const d = await scrape(url, { formats, onlyMainContent: true, timeout: Number(process.env.BENCH_TIMEOUT_MS ?? 60000) });
      writeFileSync(`${dir}/rc.md`, d.markdown ?? "");
      const m = d.metadata;
      results[tag] = { ok: !m.error, status: m.statusCode, error: m.error, finalUrl: m.url ?? m.sourceURL, engine: m.engine, rendered: m.rendered, blocked: m.blocked, unblockedBy: m.unblockedBy, route: m.route, source: m.source, appended: m.appended, warnings: d.warning, chars: (d.markdown ?? "").length, ms: Date.now() - t, branding: d.branding, transcriptChars: d.video?.transcript?.length };
    } catch (e) {
      results[tag] = { ok: false, error: `${e.code ?? ""} ${e.message}`, ms: Date.now() - t };
    }
    const r = results[tag];
    console.log(tag.padEnd(20), r.ok ? "ok " : "ERR", r.status ?? "", r.error ?? "", r.chars ?? "", `${r.ms} ms`, r.rendered ? "rendered" : "", r.blocked ? JSON.stringify(r.blocked) : "");
  }
}
const t0 = Date.now();
await Promise.all(Array.from({ length: 10 }, worker));
writeFileSync(`${outDir}/results.json`, JSON.stringify(results, null, 1));
console.log(`total ${Date.now() - t0} ms`);
process.exit(0);
