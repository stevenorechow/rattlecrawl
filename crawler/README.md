# rattlecrawl

rattlecrawl turns web pages into clean Markdown for LLMs. It has the same jobs as Firecrawl and Webclaw: scrape, crawl, map, search, structured extraction, summaries and research. It speaks Firecrawl's REST API, so existing clients work, and it runs as an MCP server for Claude and ChatGPT.

The HTML-to-Markdown step runs in a binary built with [Rattle](../rattle), a Rust-like language whose compiler proves programs correct against their contracts. See [The proved extractor](#the-proved-extractor). [`../SIDE_BY_SIDE.md`](../SIDE_BY_SIDE.md) compares it with Firecrawl and Webclaw on 28 real pages.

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

## The cheapest way to run it

- **On your own computer: no proxy, nothing to pay for.** From a home or office connection every page a proxy fetched in our tests was also fetched directly, and the proxy lost two. Run `node dist/cli.js mcp` as a local MCP server for Claude, or `serve` for the REST API. The first time a site's bot check needs the full browser, a Chromium window opens for a few seconds.
- **On a server: the Docker image, plus a proxy only if you see blocks.** Data-centre addresses are refused by some sites that home addresses are not (YouTube, in our tests). Set `RATTLECRAWL_PROXY` and the proxy is used only for the pages that were blocked directly, so the bill follows the blocked pages, not all traffic.

## Environment

| Variable | Purpose |
|---|---|
| `RATTLECRAWL_EXTRACTOR` | Path to the Rattle-built extractor binary. Default: the bundled `opt/rattlecrawl_extract`. `none` uses the TypeScript extractor. |
| `RATTLECRAWL_ENGINE=typescript` | Uses the TypeScript extractor even when a binary is set |
| `RATTLECRAWL_PROOF_MANIFEST` | The binary's proof manifest, if it is not `proof.json` beside the binary |
| `RATTLECRAWL_API_KEY` | Bearer key that `serve` requires. Without it the server is open, so keep it on localhost. |
| `ANTHROPIC_API_KEY` | Enables JSON extraction, summaries and research. The model is `RATTLECRAWL_MODEL`, default `claude-opus-5-5`. |
| `BRAVE_API_KEY`, `SEARXNG_URL` | Search provider. With neither set, search uses DuckDuckGo's HTML page, which is best effort: in our last test DuckDuckGo refused it with a bot check, and search then returns an error saying so. Set one of these for search that works. |
| `RATTLECRAWL_ALLOW_PRIVATE=1` | Allows fetching private and loopback addresses. These are refused by default. |
| `RATTLECRAWL_STATE_DIR` | Where change tracking, jobs and browser profiles are stored |
| `RATTLECRAWL_JOBS_DIR` | Where crawl, batch and research jobs are saved, if not under the state directory |
| `RATTLECRAWL_KEYS_FILE` | API keys with rate limits and monthly credits (see `src/accounts.ts`) |
| `RATTLECRAWL_PUBLIC_URL` | The server's public address, used in OAuth metadata |
| `RATTLECRAWL_PROXY` | Outbound proxy for fetches and the browser |
| `RATTLECRAWL_PROXY_MODE` | `fallback` (default): go directly first and use the proxy only after a block. `always`: send everything through it. See [Proxies](#proxies). |
| `RATTLECRAWL_FULL_BROWSER=0` | Turns off the retry in the full browser after a bot check. See [Bot checks](#bot-checks). |
| `RATTLECRAWL_REDDIT_URL` | Base URL for Reddit's JSON endpoint (for tests) |

## Proxies

Many sites refuse requests from data-centre addresses: DataDome, Cloudflare challenges, YouTube's rate limit, and Best Buy, which leaves the connection hanging. A residential proxy is the usual fix. Set it as one URL with the account's credentials, for example `RATTLECRAWL_PROXY=http://USER:PASSWORD@proxy.example.net:8000`. Percent-encode any `@` or `:` in the password.

- **Plain fetches and the browser both use it, with the credentials.** `src/test/proxy.test.ts` checks this against a local proxy that requires a password. The proxy also sets the country for `location.country`.
- **Use a proxy that tunnels HTTPS** (HTTP `CONNECT`). That is what residential and ISP proxies do. Some "unblocker" or "unlocker" products instead decrypt the traffic and re-sign it with their own certificate. Plain fetches can be pointed at that certificate with `NODE_EXTRA_CA_CERTS`, but the browser cannot. Rattlecrawl never turns off certificate checks, so with such a product the browser path fails.
- **By default the proxy is used only when it is needed** (`RATTLECRAWL_PROXY_MODE=fallback`). Each page is asked for directly first. It is asked for again through the proxy only if the direct try met a bot check, a rate limit (HTTP 429), a timeout or a network failure. A plain refusal (401, 402, 403, 404) is the site's answer and is not retried. `metadata.route` says which way the page came. Proxy traffic is billed by the megabyte, and some providers refuse hosts outright (one refused stripe.com and www.gov.uk in our runs): in those runs this mode fetched more pages than sending everything through the proxy, for about a fiftieth of the plain-request traffic. Only `scrape` (and so batch, crawl pages and extract) retries through the proxy; map, search, robots.txt and sitemap requests go directly.
- **`RATTLECRAWL_PROXY_MODE=always` sends everything through the proxy**, so no site sees the server's own address. Use it if that matters more than cost.
- **A proxy did not help from a home connection.** In our runs every page the proxy fetched was also fetched directly from the same machine. A proxy is for servers at data-centre addresses.

## Bot checks

Rattlecrawl recognises a bot check (Cloudflare, DataDome, Akamai and others) and reports it as an error naming the vendor. It never returns the check page as if it were the content. It then tries, in order:

1. **The headless browser**, which passes checks that only need JavaScript to run.
2. **The full browser.** Some checks refuse the headless build of Chromium and accept the ordinary one. This step opens Chromium with a window for the seconds the page takes. It is on wherever there is a display: on macOS and Windows, and on Linux when `DISPLAY` is set. The Docker image runs under Xvfb for it. `RATTLECRAWL_FULL_BROWSER=0` turns it off. Install the browser with `npx playwright install chromium`.
3. **The proxy, if one is set**, repeating the steps above through it.

Within one process a site's result is remembered for 15 minutes, so a crawl of a site that needed the full browser goes straight to it on the next page.

All the steps share the request's one timeout (default 30 s); a step is skipped, with a warning, when too little of it is left.

**Nothing is disguised.** The full browser is Chromium as shipped, with its own user agent, and it still tells every page that it is automated (`navigator.webdriver` is true). Rattlecrawl does not spoof fingerprints, fake a user agent, solve CAPTCHAs or click through challenges, and a site that refuses automated visitors outright still refuses it. It does differ from the headless build in one thing sites can see: its user agent does not say "Headless". Passing checks that refuse the headless build is what this step is for, so turn the step off if that does not suit your use. In our runs it passed Cloudflare's check on 8 of 11 sites that blocked the headless browser, and DataDome and PerimeterX on none.

## The proved extractor

`opt/rattlecrawl_extract` is the extractor in [`../extract`](../extract), compiled and proved by Rattle. It is the default engine; the Docker image uses it too.

- **What is proved:**
  - The binary has no undefined behaviour on any input. It cannot read or write out of bounds, use freed memory or otherwise break memory safety. The proof covers the whole program, Rattle's standard library included, and uses no axioms.
  - The converter never crashes or hangs: every one of its 69 functions (`../extract/markdown/src/`) is `#[total]`, so it cannot panic, overflow, index out of bounds or loop forever, on any input.
- **What is not proved:**
  - That the Markdown is right. Instead, a differential test checks that the binary's output is byte-identical to the TypeScript extractor's: `npm run diff -- opt/rattlecrawl_extract --cases 2000`.
  - Running out of memory or stack, which any Rattle program may abort on.
  - The 57-line CLI wrapper that reads stdin and writes stdout, which is in Rattle's Rust dialect (memory-safe, but not proved total). If the binary fails, rattlecrawl falls back to the TypeScript extractor for that page.
  - Some facts that hold across calls, such as nesting counts never going below zero, are checked at run time rather than proved. A failed check would change the output, not crash the process.
  - Anything about time or memory use beyond termination.
- **The manifest:** `opt/proof.json` records these claims, with the hashes of the binary, the compiler and the sources. `rattlecrawl engine` shows it only when its hash matches the binary in use; otherwise it says to treat the binary as unverified.
- **Which engine ran:** every response reports it in `metadata.engine`. If the binary is missing or fails, the TypeScript extractor in `src/extract/convert.ts` produces the same output.
- **What runs outside the proof:** after the converter, TypeScript may add the page's `<h1>` (when main-content extraction left it out), product details from JSON-LD, video details and a caption transcript. `metadata.appended` lists what was added. Reddit threads are built from Reddit's JSON, not by the converter, and `metadata.source` says so.
- **Which machines run it:** x86-64 Linux with a Haswell-or-later CPU (2013 on; it uses AVX2-era instructions). On anything else, including arm64, older x86-64 CPUs and x86-64 containers under Apple's Rosetta, the TypeScript extractor runs instead, with identical output, and `rattlecrawl engine` says which is active and why.
- **Rebuilding it:** on x86-64 Linux with Rattle's compiler at `../rattle/build/rattle`, run `cd ../extract && bazel build //cli:rattlecrawl_extract`. That proves the extractor, Rattle's logic and its standard library. Building the compiler from source takes hours; see [`../rattle/README.md`](../rattle/README.md). For quick, unproved builds during the bootstrap, use `../extract/build-unproved.sh`.

[`../VIABILITY.md`](../VIABILITY.md) has the measurements.

## REST API (Firecrawl v1 shape)

| Method | Path | Body |
|---|---|---|
| POST | `/v1/scrape` | `url`, `formats` (`markdown`, `html`, `rawHtml`, `links`, `images`, `screenshot`, `screenshot@fullPage`, `json`, `summary`, `changeTracking`, `branding`, and more), `onlyMainContent`, `waitFor`, `actions`, `mobile`, `jsonOptions`, `render`, `maxAge`, `profile`. Product pages also return `product`; YouTube pages return `video` with a transcript. |
| POST | `/v1/batch/scrape`, then GET `/v1/batch/scrape/:id` | `urls` and scrape options |
| POST | `/v1/crawl`, then GET and DELETE `/v1/crawl/:id` | `url`, `limit`, `maxDepth`, `includePaths`, `excludePaths`, `allowSubdomains`, `ignoreRobotsTxt`, `scrapeOptions` |
| POST | `/v1/map` | `url`, `search`, `limit`, `includeSubdomains` |
| POST | `/v1/search` | `query`, `limit`, `scrapeOptions`, `sources` (`web`, `images`) |
| POST | `/v1/llmstxt`, `/v1/deep-research`, then GET `/:id` | `url`, `maxUrls`; `query` |
| GET | `/v1/team/credit-usage` | Credits used and left this month for the calling key |
| POST | `/v1/extract` | `urls` (a URL ending in `/*` is crawled), `prompt`, `schema` |
| POST | `/v1/research` | `question` |
| POST | `/v1/brand` | `url` |
| GET | `/v1/engine` | Which extractor is active and its proof manifest |

## Using it from Claude and ChatGPT

- **Claude Desktop or Claude Code, local.** Add an MCP server whose command is `node /path/to/crawler/dist/cli.js mcp`.
- **claude.ai custom connector.** Point it at `https://your-host/mcp` and choose API key, sent as "Authorization: Bearer". The key is `RATTLECRAWL_API_KEY`.
- **ChatGPT connector (developer mode).** Choose OAuth: the server registers ChatGPT as a client and asks the user for their rattlecrawl API key on its sign-in page. Without OAuth, use `https://your-host/mcp/<RATTLECRAWL_API_KEY>` with "No authentication"; the key then appears in that URL, so treat the URL as a secret.
- **Credits:** every tool result ends with the credits that call used and, for keys with a monthly limit, how many are left. A scrape that fails is refunded.

The MCP tools are:

- `search` and `fetch`, in the shape ChatGPT expects;
- `rattlecrawl_scrape`, `rattlecrawl_interact`, `rattlecrawl_batch_scrape`, `rattlecrawl_crawl` and `rattlecrawl_crawl_status`;
- `rattlecrawl_map`, `rattlecrawl_search` (web or images), `rattlecrawl_extract`, `rattlecrawl_summarize`, `rattlecrawl_research` and `rattlecrawl_llmstxt`;
- `rattlecrawl_brand`, `rattlecrawl_diff`, `rattlecrawl_profiles` and `rattlecrawl_engine`.

## Tests and benchmarks

```sh
npm test                                   # unit and integration tests against a local site
npm run bench                              # quality vs Firecrawl and speed, on fixtures/ (not in git)
npm run diff -- path/to/rattlecrawl_extract  # Rattle binary vs TypeScript, byte for byte, plus hostile inputs
npm run targeted                           # 560 targeted cases, binary vs TypeScript
node dist/bench/sbs.js DIR                 # side-by-side: rattlecrawl on DIR/<page>/raw.html
python3 -I bench/sbs/checks.py DIR         # score fc.md, wc.md and rc.md against the checklist
```
