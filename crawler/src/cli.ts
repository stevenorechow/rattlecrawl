#!/usr/bin/env node
// rattlecrawl command line.

import { readFileSync } from "node:fs";
import { crawl } from "./crawl.js";
import { engineInfo } from "./engine.js";
import { toMarkdown } from "./extract.js";
import { mapSite } from "./map.js";
import { VERSION } from "./mcp.js";
import { closeBrowser } from "./render.js";
import { extractFromUrls, research } from "./research.js";
import { scrape, type Format } from "./scrape.js";
import { search } from "./search.js";

const HELP = `rattlecrawl ${VERSION}: web pages to clean Markdown, with an HTML extractor written in Rattle.

Usage:
  rattlecrawl scrape URL [--format markdown,links,...] [--all] [--render auto|always|never] [--json]
  rattlecrawl crawl URL [--limit N] [--depth N] [--include REGEX] [--exclude REGEX] [--json]
  rattlecrawl map URL [--search TERM] [--limit N]
  rattlecrawl search QUERY [--limit N] [--scrape]
  rattlecrawl extract URL... --prompt TEXT [--schema FILE]
  rattlecrawl research QUESTION
  rattlecrawl convert [BASE_URL] [--all] < page.html     (offline HTML to Markdown)
  rattlecrawl engine                                      (which extractor is active)
  rattlecrawl serve [--port 3002] [--host 127.0.0.1]      (REST API + MCP over HTTP at /mcp)
  rattlecrawl mcp                                         (MCP over stdio)
  rattlecrawl keys add NAME [--rate N] [--credits N]      (create an API key; per-minute and monthly limits)

Environment:
  RATTLECRAWL_EXTRACTOR   path to the Rattle-built extractor binary
  RATTLECRAWL_API_KEY     bearer key required by 'serve'
  RATTLECRAWL_KEYS_FILE   more keys, with limits and usage counting (see 'keys add')
  RATTLECRAWL_PROXY       proxy for fetches and the browser
  ANTHROPIC_API_KEY       for extract, summary, research (model: RATTLECRAWL_MODEL, default claude-opus-5-5)
  BRAVE_API_KEY / SEARXNG_URL   search provider (default: DuckDuckGo HTML)
`;

function parse(argv: string[]) {
  const pos: string[] = [];
  const flags: Record<string, string | true> = {};
  const multi: Record<string, string[]> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split("=", 2);
      const v = inline ?? (argv[i + 1] && !argv[i + 1].startsWith("--") && !["all", "json", "scrape"].includes(k) ? argv[++i] : true);
      flags[k] = v;
      if (typeof v === "string") (multi[k] ??= []).push(v);
    } else pos.push(a);
  }
  return { pos, flags, multi };
}

const out = (v: unknown) => process.stdout.write((typeof v === "string" ? v : JSON.stringify(v, null, 2)) + "\n");
const num = (v: string | true | undefined) => (typeof v === "string" ? Number(v) : undefined);

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, flags, multi } = parse(rest);
  switch (cmd) {
    case "scrape": {
      if (!pos[0]) break;
      const formats = typeof flags.format === "string" ? (flags.format.split(",") as Format[]) : undefined;
      const doc = await scrape(pos[0], { formats, onlyMainContent: !flags.all, render: flags.render as "auto" | undefined });
      if (flags.json || (formats && formats.join() !== "markdown")) out(doc);
      else {
        out(doc.markdown ?? "");
        process.stderr.write(`[${doc.metadata.statusCode} ${doc.metadata.url} engine=${doc.metadata.engine} ${doc.metadata.extractMs} ms${doc.metadata.rendered ? " rendered" : ""}]\n`);
      }
      return 0;
    }
    case "crawl": {
      if (!pos[0]) break;
      const docs = await crawl(pos[0], {
        limit: num(flags.limit) ?? 20,
        maxDepth: num(flags.depth),
        includePaths: multi.include,
        excludePaths: multi.exclude,
        onDocument: (d) => process.stderr.write(`crawled ${d.metadata.url}\n`),
        onError: (u, e) => process.stderr.write(`failed ${u}: ${e}\n`),
      });
      if (flags.json) out(docs);
      else for (const d of docs) out(`<!-- ${d.metadata.url} -->\n${d.markdown ?? ""}`);
      return 0;
    }
    case "map":
      if (!pos[0]) break;
      out((await mapSite(pos[0], { search: flags.search as string | undefined, limit: num(flags.limit) })).join("\n"));
      return 0;
    case "search":
      if (!pos.length) break;
      out(await search(pos.join(" "), { limit: num(flags.limit), scrapeOptions: flags.scrape ? { formats: ["markdown"] } : undefined }));
      return 0;
    case "extract": {
      if (!pos.length) break;
      const schema = typeof flags.schema === "string" ? JSON.parse(readFileSync(flags.schema, "utf8")) : undefined;
      out(await extractFromUrls(pos, { prompt: flags.prompt as string | undefined, schema }));
      return 0;
    }
    case "research": {
      if (!pos.length) break;
      const r = await research(pos.join(" "));
      out(r.answer + "\n\n" + r.sources.map((s) => `[${s.n}] ${s.url}`).join("\n"));
      return 0;
    }
    case "convert": {
      const html = readFileSync(0);
      const r = await toMarkdown(new Uint8Array(html), pos[0] ?? "", !flags.all);
      process.stdout.write(r.markdown);
      process.stderr.write(`[engine=${r.engine} ${r.ms.toFixed(1)} ms${r.fallbackReason ? ` fallback: ${r.fallbackReason}` : ""}]\n`);
      return 0;
    }
    case "engine":
      out(await engineInfo());
      return 0;
    case "keys": {
      if (pos[0] !== "add" || !pos[1]) throw new Error("usage: rattlecrawl keys add NAME [--rate N] [--credits N]");
      const { addKey } = await import("./accounts.js");
      const key = addKey(pos[1], num(flags.rate), num(flags.credits));
      out(`${key}\n(shown once; only its hash is stored in ${process.env.RATTLECRAWL_KEYS_FILE})`);
      return 0;
    }
    case "serve": {
      const { startServer } = await import("./server.js");
      const port = num(flags.port) ?? Number(process.env.PORT ?? 3002);
      const host = typeof flags.host === "string" ? flags.host : process.env.HOST ?? "127.0.0.1";
      await startServer(port, host);
      process.stderr.write(`rattlecrawl ${VERSION} listening on http://${host}:${port} (REST /v1, MCP /mcp)\n`);
      if (!process.env.RATTLECRAWL_API_KEY && host !== "127.0.0.1" && host !== "localhost") {
        process.stderr.write("warning: RATTLECRAWL_API_KEY is not set, so anyone who can reach this port can use it\n");
      }
      exitOnSignal();
      return -1; // keep running
    }
    case "mcp": {
      const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
      const { buildMcpServer } = await import("./mcp.js");
      await buildMcpServer().connect(new StdioServerTransport());
      exitOnSignal();
      return -1;
    }
    case "--version":
    case "-v":
      out(VERSION);
      return 0;
  }
  process.stdout.write(HELP);
  return cmd && cmd !== "help" && cmd !== "--help" && cmd !== "-h" ? 2 : 0;
}

// Playwright installs its own SIGINT and SIGTERM handlers, which close
// Chromium but do not end the process, so a long-running command would keep
// serving with a closed browser. Close it and exit instead.
function exitOnSignal(): void {
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.once(sig, () => {
      void closeBrowser().finally(() => process.exit(0));
    });
  }
}

// Exit only once what was written to stdout has left the process. Exiting
// straight away cuts long output short when stdout is a pipe.
function exitWhenFlushed(code: number): void {
  process.exitCode = code;
  process.stdout.write("", () => process.exit(code));
}

main().then(
  async (code) => {
    if (code >= 0) {
      await closeBrowser();
      exitWhenFlushed(code);
    }
  },
  async (e: Error) => {
    process.stderr.write(`error: ${e.message}\n`);
    await closeBrowser();
    exitWhenFlushed(1);
  },
);
