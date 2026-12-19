# rattlecrawl

rattlecrawl turns web pages into clean Markdown for LLMs. It has the same jobs as Firecrawl and Webclaw: scrape, crawl, map, search, structured extraction, summaries and research. It speaks Firecrawl's REST API, so existing clients work, and it runs as an MCP server for Claude and ChatGPT.

The HTML-to-Markdown step can run in a binary built with [Rattle](../rattle), a Rust-like language whose compiler proves programs correct against their contracts. See [The proved extractor](#the-proved-extractor).

## Quick start

```sh
npm install
npm run build
node dist/cli.js scrape https://example.com
node dist/cli.js crawl https://example.com --limit 20
node dist/cli.js map https://example.com --search blog
node dist/cli.js serve --port 3002        # REST API, plus MCP at /mcp
```

JavaScript rendering, screenshots and page actions need Playwright and Chromium: `npx playwright install chromium`. Without them, pages are fetched over plain HTTP.

## Environment

| Variable | Purpose |
|---|---|
| `RATTLECRAWL_EXTRACTOR` | Path to the Rattle-built extractor binary, such as `opt/rattlecrawl_extract` |
| `RATTLECRAWL_ENGINE=typescript` | Uses the TypeScript extractor even when a binary is set |
| `RATTLECRAWL_PROOF_MANIFEST` | The binary's proof manifest, if it is not `proof.json` beside the binary |
| `RATTLECRAWL_API_KEY` | Bearer key that `serve` requires. Without it the server is open, so keep it on localhost. |
| `ANTHROPIC_API_KEY` | Enables JSON extraction, summaries and research. The model is `RATTLECRAWL_MODEL`, default `claude-opus-5-5`. |
| `BRAVE_API_KEY`, `SEARXNG_URL` | Search provider. With neither set, search uses DuckDuckGo's HTML page, which is best effort. |
| `RATTLECRAWL_ALLOW_PRIVATE=1` | Allows fetching private and loopback addresses. These are refused by default. |
| `RATTLECRAWL_STATE_DIR` | Where change tracking stores earlier versions of pages |

## The proved extractor

`opt/rattlecrawl_extract` is the extractor in [`../extract`](../extract), compiled and proved by Rattle. Set `RATTLECRAWL_EXTRACTOR` to its path to use it; the Docker image does this.

- **What is proved:**
  - The binary has no undefined behaviour on any input. It cannot read or write out of bounds, use freed memory or otherwise break memory safety. The proof covers the whole program, Rattle's standard library included, and uses no axioms.
  - Just over half of the extractor is total: it cannot panic, overflow, index out of bounds or loop forever, on any input. This covers character references, byte and tag classes, link resolution, attribute and tag scanning, the converter's state and its text output (`../extract/markdown/src/entities.rt`, `text.rt`, `url.rt`, `scan.rt` and `state.rt`; 1,135 of 2,088 lines). Like any Rattle program, it can still abort if memory or stack runs out. Two cross-function facts (counters below `usize::MAX`, table indexes in range) are guarded at run time rather than proved.
- **What is not proved:**
  - That the Markdown is right. Instead, a differential test checks that the binary's output is byte-identical to the TypeScript extractor's: `npm run diff -- opt/rattlecrawl_extract --cases 2000`.
  - That the rest, in `lib.rt` (the tokenizer's main loop, the tag stack and the writer for elements), never aborts. It is in Rattle's Rust dialect, where an overflow or a bad index aborts the process; rattlecrawl then falls back to the TypeScript extractor for that page.
  - Anything about time or memory use.
- **The manifest:** `opt/proof.json` records these claims, with the hashes of the binary, the compiler and the sources. `rattlecrawl engine` shows it only when its hash matches the binary in use; otherwise it says to treat the binary as unverified.
- **Which engine ran:** every response reports it in `metadata.engine`. If the binary is missing or fails, the TypeScript extractor in `src/extract/convert.ts` produces the same output.
- **Rebuilding it:** on x86-64 Linux with Rattle's compiler at `../rattle/build/rattle`, run `cd ../extract && bazel build //cli:rattlecrawl_extract`. That proves the extractor, Rattle's logic and its standard library. Building the compiler from source takes hours; see [`../rattle/README.md`](../rattle/README.md). For quick, unproved builds during the bootstrap, use `../extract/build-unproved.sh`.

[`../VIABILITY.md`](../VIABILITY.md) has the measurements.

## REST API (Firecrawl v1 shape)

| Method | Path | Body |
|---|---|---|
| POST | `/v1/scrape` | `url`, `formats` (`markdown`, `html`, `rawHtml`, `links`, `images`, `screenshot`, `screenshot@fullPage`, `json`, `summary`, `changeTracking`, `branding`), `onlyMainContent`, `waitFor`, `actions`, `mobile`, `jsonOptions`, `render` |
| POST | `/v1/batch/scrape`, then GET `/v1/batch/scrape/:id` | `urls` and scrape options |
| POST | `/v1/crawl`, then GET and DELETE `/v1/crawl/:id` | `url`, `limit`, `maxDepth`, `includePaths`, `excludePaths`, `allowSubdomains`, `ignoreRobotsTxt`, `scrapeOptions` |
| POST | `/v1/map` | `url`, `search`, `limit`, `includeSubdomains` |
| POST | `/v1/search` | `query`, `limit`, `scrapeOptions` |
| POST | `/v1/extract` | `urls` (a URL ending in `/*` is crawled), `prompt`, `schema` |
| POST | `/v1/research` | `question` |
| POST | `/v1/brand` | `url` |
| GET | `/v1/engine` | Which extractor is active and its proof manifest |

## Using it from Claude and ChatGPT

- **Claude Desktop or Claude Code, local.** Add an MCP server whose command is `node /path/to/crawler/dist/cli.js mcp`.
- **claude.ai custom connector.** Point it at `https://your-host/mcp` and choose API key, sent as "Authorization: Bearer". The key is `RATTLECRAWL_API_KEY`.
- **ChatGPT connector (developer mode).** ChatGPT offers only OAuth or no authentication, so use the URL `https://your-host/mcp/<RATTLECRAWL_API_KEY>` with "No authentication". The key then appears in that URL, so treat the URL as a secret.

The MCP tools are:

- `search` and `fetch`, in the shape ChatGPT expects;
- `rattlecrawl_scrape`, `rattlecrawl_batch_scrape`, `rattlecrawl_crawl` and `rattlecrawl_crawl_status`;
- `rattlecrawl_map`, `rattlecrawl_search`, `rattlecrawl_extract`, `rattlecrawl_summarize` and `rattlecrawl_research`;
- `rattlecrawl_brand`, `rattlecrawl_diff` and `rattlecrawl_engine`.

## Tests and benchmarks

```sh
npm test                                   # unit and integration tests against a local site
npm run bench                              # quality vs Firecrawl and speed, on fixtures/ (not in git)
npm run diff -- path/to/rattlecrawl_extract  # Rattle binary vs TypeScript, byte for byte, plus hostile inputs
```
