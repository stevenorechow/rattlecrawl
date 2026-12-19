# Rattlecrawl: viability report

Status: **morning report**. Last update: 2026-12-19 11:30 UTC. The Rattle compiler is still bootstrapping, so the proof result is *pending*; everything else below is measured.

## Bottom line (provisional)

- **The product works without Rattle.** The scraper (`crawler/`) runs today: a Firecrawl-compatible REST API, a CLI, and an MCP server for Claude and ChatGPT. Its extractor matches Firecrawl's main-content Markdown closely, with a median word F1 of 0.98 across 10 real pages.
- **The Rattle extractor works, but is not proved yet.**
  - The port (`extract/`) compiles with the bootstrap compiler. Its binary gives byte-identical output to the TypeScript extractor on 2,056 inputs, and never crashed. The inputs are the 10 real pages and 18 hostile cases, each in both modes, plus 2,000 small random documents (20–420 bytes), each in one randomly chosen mode. `extract/build-unproved.sh` reproduces the binary bit for bit.
  - The compiler caught one real bug in the port: a function that named another function's variables.
  - The proof has not run. It needs a compiler with the prover (stage 2 or later of the bootstrap), and then proofs of Rattle's logic and standard library. Stage 2 is running much faster than stage 1 did. The proof run starts as soon as a stage-2 compiler exists, and this report will be updated with its result. Until then, "formally verified" cannot be claimed.
- **The selling point is weaker than it sounds**, even if every proof goes through:
  - Rattle's Rust dialect proves memory safety. Webclaw is written in safe Rust, which already rules out memory corruption, so "memory-safe" does not separate us from Webclaw.
  - The claim that would separate us is "proved never to crash or hang on any input". That needs plain-Rattle `#[total]` proofs, which are more work and not attempted yet.
  - Buyers of scraping APIs choose on anti-bot handling, proxies, JavaScript rendering, price and reliability. Rattlecrawl has nothing special on any of those.
- **Domain:** the recommendation is at the end, under [Domain recommendation](#domain-recommendation).

## What exists, and in what state

"Tested" means run in this container. Every test ran against localhost; no real website was fetched, because this environment blocks outbound web hosts.

| Component | Written | Type-checks or builds | Tested |
|---|---|---|---|
| TypeScript extractor (`crawler/src/extract/convert.ts`) | yes | yes | yes: 10 real pages vs Firecrawl, plus 156 generated hostile inputs (no crash) |
| Scrape: fetch, redirects, charset, size cap, metadata, links, images | yes | yes | yes (localhost) |
| Browser rendering (Playwright): automatic for JavaScript-built pages, screenshots, actions | yes | yes | rendering and screenshots tested (localhost); actions are untested |
| Crawl: same site, robots.txt, sitemaps, depth, limit, include/exclude, concurrency | yes | yes | yes (localhost) |
| Map: sitemaps, sitemap indexes, gzip, page links, search filter | yes | yes | yes (localhost; gzip and indexes untested) |
| Batch scrape, crawl jobs with status and cancel | yes | yes | crawl jobs tested; batch untested |
| Change tracking, with a line diff | yes | yes | partly: the test reports "new" but never "same" or "changed" |
| Brand extraction: name, logo, colours, fonts, socials | yes | yes | no |
| Search: Brave, SearXNG, DuckDuckGo HTML | yes | yes | DuckDuckGo result parsing only; no live provider call |
| LLM extract, summary, research (Claude API, `claude-opus-5-5`) | yes | yes | no: there is no API key in this environment |
| REST API: `/v1` (and `/v2`) scrape, batch, crawl, map, search, extract, research, brand, engine | yes | yes | scrape, map, crawl and auth tested |
| MCP over Streamable HTTP (`/mcp`, or `/mcp/<key>` for ChatGPT) | yes | yes | yes: tools listed and called with the official MCP client |
| MCP over stdio (`rattlecrawl mcp`) | yes | yes | yes: tools listed and called |
| Rattle extractor (`extract/markdown/src/lib.rt`, about 1,950 lines, Rust dialect) | yes | builds unproved (stage-1 compiler); **not proved** | yes: byte-identical to TypeScript on 2,056 inputs, no crashes; the product's 22 tests also pass with it as the engine |
| Differential harness, Rattle vs TypeScript (`crawler/src/bench/diff.ts`) | yes | yes | yes, against the real Rattle binary |

22 automated tests pass (`cd crawler && npm test`).

## Extraction quality vs Firecrawl

Our output is compared with Firecrawl's `onlyMainContent` Markdown for the same HTML. The score is word-level F1, after link targets and image URLs are stripped (`crawler/scripts/agreement.py`). Firecrawl is the reference here, not ground truth. Most of the remaining gap comes from Firecrawl's own artifacts, such as raw `<td>` HTML left in MDN's Markdown, `<br>` inside table cells, and `_word_` emphasis.

| Page | HTML KB | Ours KB | F1 vs Firecrawl | TypeScript ms |
|---|---|---|---|---|
| arxiv | 42 | 7.4 | 0.940 | 3.1 |
| effective-go | 153 | 103.3 | 0.997 | 5.3 |
| github-repo | 546 | 22.6 | 0.983 | 9.5 |
| hackernews | 36 | 12.0 | 0.999 | 1.4 |
| mdn | 661 | 52.1 | 0.889 | 14.0 |
| npr-text | 6 | 2.3 | 1.000 | 0.2 |
| paulgraham | 78 | 67.1 | 0.953 | 2.5 |
| python-docs | 83 | 19.2 | 0.990 | 2.5 |
| react-learn | 283 | 16.0 | 0.966 | 6.5 |
| wikipedia | 175 | 46.3 | 0.979 | 7.0 |

- **Speed:** the TypeScript extractor runs at 31–39 MB/s across two runs, warm and in process.
- **Rattle speed (current build):** 2–10× slower per page than TypeScript, for example 67 ms against 15 ms on MDN. This is not a fair comparison yet:
  - Each Rattle call starts a new process, while TypeScript runs warm in process.
  - The binary used the bootstrap compiler's baseline code generator, which does not optimise.
  - The product's build (`o3 = True`) needs the final compiler.
- **Webclaw** was not compared quantitatively: its batch output was too large to return through its MCP tool, and it is not on crates.io.
- **Webclaw spot check (arxiv):** Webclaw's Markdown kept arXiv's boilerplate, such as the "Bibliographic Tools", "Demos" and arXivLabs toggles and the BibSonomy and Reddit buttons. Ours and Firecrawl's drop it. That is one page and a qualitative judgement, not a measurement.

## The Rattle part

- **What the port is:** a function-by-function translation of the TypeScript extractor into Rattle's Rust dialect, at `extract/markdown/src/lib.rt`. A CLI, `extract/cli/src/main.rt`, reads HTML on stdin and writes Markdown on stdout. The product calls it as a subprocess when `RATTLECRAWL_EXTRACTOR` is set, and falls back to TypeScript if it fails. Every response's `metadata.engine` says which engine ran.
- **How it was built tonight:** with the stage-1 bootstrap compiler, which has no prover, against stage 2's library interfaces. That build is unproved and its code is unoptimised. Rattle's README says such builds carry no guarantees.
- **What a successful `bazel build` would prove:**
  - The Rust dialect's guarantee: no undefined behaviour and no memory-safety violation.
  - An index out of range, overflow or failed `unwrap` still aborts the process. The service then falls back to TypeScript for that page.
  - Running out of stack or heap is also allowed to abort.
  - It proves nothing about whether the output is correct. That is what the differential test checks.
- **Compiler bootstrap cost:** this is a viability finding in its own right.
  - The README says four to six hours on 12 cores with 32 GiB of memory.
  - This container has 4 cores and 15 GiB, plus 24 GiB of swap that I added.
  - Started at 06:51 UTC. Stage 0 (AnTT, built by Cargo) took 18 minutes, and stage 1 took 4 hours 5 minutes (07:10 to 11:15). Stage 2 began at 11:15; stages 3 to 5 follow it.
  - After the compiler, a first proof also has to prove the logic and the standard library. The README estimates 90 minutes on 12 cores for that, and this repository has no release with those results precomputed.
  - Upstream (`anthropics/rattle`) publishes no releases: no prebuilt compiler and no precomputed proof results. Bootstrapping is the only documented way to get a compiler, so this cost is Rattle's, not only this sandbox's. Anyone who builds or audits Rattlecrawl's proofs pays it once per machine, until upstream ships binaries.
- **Platform limits:** Rattle supports only x86-64 Linux. It has no package manager, and its standard library is incomplete: no networking, TLS or HTML parsing. This is why only the extractor is in Rattle and everything else is TypeScript.

## Feature parity with Firecrawl and Webclaw

| Feature | Firecrawl | Webclaw | Rattlecrawl |
|---|---|---|---|
| Scrape to Markdown, HTML, raw HTML, links | yes | yes | yes, tested |
| Main-content extraction | yes | yes | yes, tested (F1 0.98 vs Firecrawl) |
| JavaScript rendering | yes | yes | yes, tested (Playwright, automatic) |
| Screenshots | yes | partial | yes, tested |
| Page actions: click, type, scroll, wait, JavaScript | yes | no | written, untested |
| Crawl with robots.txt and sitemaps | yes | yes | yes, tested |
| Map | yes | yes | yes, tested |
| Batch scrape | yes | yes | written, untested |
| Search | yes (own index and partners) | yes | written; needs a Brave key or a SearXNG instance for reliable results |
| LLM JSON extraction with a schema | yes | yes | written, untested (needs an Anthropic key) |
| Summaries | yes | yes | written, untested |
| Deep research | yes | yes | written, untested |
| Change tracking | yes | no | written, partly tested |
| Brand extraction | yes | yes | written, untested |
| PDF documents | yes | partial | yes, tested (text through pdf.js; no OCR, tables or layout) |
| Office documents (Word, Excel, PowerPoint) | yes | partial | **no**: returns `UNSUPPORTED_CONTENT` |
| Anti-bot handling, residential proxies, CAPTCHA | yes | partial | **no** |
| Hosted service, accounts, billing, dashboard | yes | yes | **no** |
| MCP for Claude | yes | yes | yes, tested over stdio and HTTP |
| MCP for ChatGPT | yes | yes | yes, via `/mcp/<key>` (see below); not tested with ChatGPT itself |
| Formally verified extractor | no | no | **not yet**: written and tested; the memory-safety proof has not run |

## Connecting to Claude and ChatGPT

- **Claude:**
  - claude.ai custom connectors accept an API key sent as `Authorization: Bearer`, which matches `RATTLECRAWL_API_KEY`. Source: Claude's help article "Get started with custom connectors using remote MCP".
  - Claude Desktop and Claude Code can also run `rattlecrawl mcp` locally over stdio.
- **ChatGPT:**
  - OpenAI's custom MCP guide lists OAuth, no authentication, or both. It does not offer an API-key header.
  - The server therefore also accepts the key in the path, `/mcp/<key>`, so ChatGPT can connect in "No authentication" mode. Firecrawl's hosted MCP uses the same pattern.
  - The drawback: the key appears in URLs and in logs.
  - A multi-user hosted product would need OAuth, which is not built.

## Known gaps and risks

- **Never run against real sites from here:** the real-site fetch path, all three search providers, every LLM path, and ChatGPT itself.
- **DNS rebinding:** the private-address guard resolves DNS separately from the fetch. Rebinding could get past it, so a hosted deployment should also restrict egress at the network level.
- **Job store is in memory:** crawl and batch jobs are lost on restart, and they do not scale beyond one process.
- **Fallback model on refusal:** LLM calls send `fallbacks: "default"` (the server-side fallback beta). If Claude declines a request, the API retries it on a fallback model.

## Domain recommendation

**Recommendation: don't buy it yet.** Buy it when you decide to spend the next few weeks on this. Confidence: moderate.

- **The money is not the issue.** A .com costs about $10–15 a year. The question is whether there is a business to put on it.
- **Against:**
  - The working product is a capable self-hosted Firecrawl alternative, but Firecrawl and Webclaw win on what scraping buyers choose by: anti-bot handling, proxies, hosting and reliability.
  - The Rattle angle is real but thin today. It is not proved yet, and the near-term proof (memory safety) is what safe Rust already gives Webclaw.
- **For:** a defensible angle exists, a parser for untrusted HTML that is *proved never to crash or hang* (`#[total]`). No competitor can say that. It suits AI-agent builders and security-conscious teams who feed scraped pages to models. It is weeks of proof work, not a night.
- **Name risk** (low confidence): "Rattle" is Anthropic's product name. A product named after it could be read as affiliated, or draw a trademark complaint. Check before you spend on branding.
- **If you go ahead, in order:**
  1. Let the bootstrap finish and run the memory-safety proof.
  2. Prove `#[total]` on the tokenizer, the smallest piece that carries the claim.
  3. Then buy the domain and decide on hosting.
