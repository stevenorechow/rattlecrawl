# rattlecrawl

rattlecrawl turns web pages into clean Markdown for LLMs. It has the same jobs as Firecrawl and Webclaw: scrape, crawl, map, search, structured extraction, summaries and research. It speaks Firecrawl's REST API, so existing clients work, and it runs as an MCP server for Claude and ChatGPT.

The HTML-to-Markdown step can run in a binary built with [Rattle](../rattle), a Rust-like language whose compiler proves programs memory-safe. That binary is in [`../extract`](../extract). Set `RATTLECRAWL_EXTRACTOR` to its path to use it. If it is not set, or the binary fails on a page, the TypeScript extractor in `src/extract/convert.ts` produces the same output. Every response reports which one ran, in `metadata.engine`. [`../VIABILITY.md`](../VIABILITY.md) has the current state of the Rattle build and what it proves.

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
| `RATTLECRAWL_EXTRACTOR` | Path to the Rattle-built extractor binary |
| `RATTLECRAWL_API_KEY` | Bearer key that `serve` requires. Without it the server is open, so keep it on localhost. |
| `ANTHROPIC_API_KEY` | Enables JSON extraction, summaries and research. The model is `RATTLECRAWL_MODEL`, default `claude-opus-5-5`. |
| `BRAVE_API_KEY`, `SEARXNG_URL` | Search provider. With neither set, search uses DuckDuckGo's HTML page, which is best effort. |
| `RATTLECRAWL_ALLOW_PRIVATE=1` | Allows fetching private and loopback addresses. These are refused by default. |
| `RATTLECRAWL_STATE_DIR` | Where change tracking stores earlier versions of pages |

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
