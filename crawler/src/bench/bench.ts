// Speed and agreement benchmark over the fixtures.
//
//   node dist/bench/bench.js [BINARY]
//
// For each fixture: output size, word-level F1 against Firecrawl's Markdown
// (scripts/agreement.py), and median conversion time for the TypeScript
// extractor (in process) and, if given, the binary (per call, including
// process start).

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBinary } from "../extract.js";
import { htmlToMarkdown } from "../extract/convert.js";

const enc = new TextEncoder();
const root = join(import.meta.dirname, "../..");
const fixtures = join(root, "fixtures");

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

async function main() {
  const bin = process.argv[2];
  const tmp = mkdtempSync(join(tmpdir(), "rc-bench-"));
  const rows: string[] = [];
  rows.push(`| Page | HTML KB | Ours KB | F1 vs Firecrawl | TS ms | ${bin ? "Binary ms |" : ""}`);
  rows.push(`|---|---|---|---|---|${bin ? "---|" : ""}`);
  let totalBytes = 0;
  let totalTs = 0;
  for (const dir of readdirSync(fixtures).sort()) {
    const page = join(fixtures, dir, "page.html");
    if (!existsSync(page)) continue;
    const html = new Uint8Array(readFileSync(page));
    const base = enc.encode("https://example.com/");
    const times: number[] = [];
    let out: Uint8Array = new Uint8Array();
    for (let i = 0; i < 7; i++) {
      const t = performance.now();
      out = htmlToMarkdown(html, base, true);
      times.push(performance.now() - t);
    }
    totalBytes += html.length;
    totalTs += median(times);
    const ours = join(tmp, dir + ".md");
    writeFileSync(ours, out);
    let f1 = "n/a";
    const ref = join(fixtures, dir, "firecrawl.md");
    if (existsSync(ref)) {
      const r = execFileSync("python3", ["-I", join(root, "scripts/agreement.py"), ours, ref], { encoding: "utf8" });
      f1 = /f1=([\d.]+)/i.exec(r)?.[1] ?? r.trim();
    }
    let binCol = "";
    if (bin) {
      const bt: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t = performance.now();
        await runBinary(bin, html, "https://example.com/", true, 60_000);
        bt.push(performance.now() - t);
      }
      binCol = ` ${median(bt).toFixed(1)} |`;
    }
    rows.push(`| ${dir} | ${(html.length / 1024).toFixed(0)} | ${(out.length / 1024).toFixed(1)} | ${f1} | ${median(times).toFixed(1)} |${binCol}`);
  }
  console.log(rows.join("\n"));
  console.log(`\nTypeScript extractor throughput: ${(totalBytes / 1024 / 1024 / (totalTs / 1000)).toFixed(1)} MB/s (median per page, warm, in process)`);
}

main();
