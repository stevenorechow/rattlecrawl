# Rattlecrawl: viability report

Status: **morning report**. Last update: 2026-12-19 13:20 UTC. Everything below was measured in this container unless it says otherwise.

## Bottom line

- **The product works.** The scraper (`crawler/`) runs today: a Firecrawl-compatible REST API, a CLI, and an MCP server for Claude and ChatGPT. Its extractor matches Firecrawl's main-content Markdown closely, with a median word F1 of 0.98 across 10 real pages.
- **The Rattle extractor is proved, and it works.**
  - Entity decoding is also proved **total**: it cannot crash, overflow or hang on any input. That is the first piece of the stronger claim described below.
  - `bazel build //cli:rattlecrawl_extract` passed every proof step: the extractor's contracts, typing and theorem, and the whole-program verdict. The same build proved Rattle's logic and the standard library crates it uses. It took no precomputed results.
  - **What that proves:** the binary has no undefined behaviour on any input. It cannot read or write out of bounds, use freed memory or otherwise violate memory safety. No axioms are involved, because there is no foreign code.
  - **What it does not prove:**
    - That the output is right. The differential test checks that: the proved binary's output is byte-identical to the TypeScript extractor's on 4,056 distinct inputs, and it never crashed. Those are the 10 real pages and 18 hostile cases, each in both modes, plus 4,000 small random documents of 20–420 fragments each (tags, text, entities, comments, invalid UTF-8).
    - That it never aborts. In Rattle's Rust dialect, an overflow, a bad index or a failed `unwrap` aborts the process; the product then falls back to TypeScript.
    - That it finishes or stays within any time or memory bound.
  - **Speed:** the proved binary (O3) is about as fast as the TypeScript extractor, even though each call starts a new process. It is faster on large pages, for example 9.5 ms against 14.6 ms on MDN.
  - The compiler caught one real bug in the port before any test ran: a function that used another function's variables.
- **The selling point is real but narrow.**
  - "Memory-safe" alone barely separates us from Webclaw, which is written in Rust.
  - There is a difference in kind: Rust's safety rests on the compiler and on the `unsafe` code inside Rust's standard library and any libraries it uses. Rattle's proof covers the whole program, the standard library included, and a proved backend carries it down to the x86 code. Most buyers will not weigh that difference.
  - The claim that would clearly stand out is "proved never to crash or hang on any input" (`#[total]`). **The first piece is done:** character-reference decoding (`extract/markdown/src/entities.rt`, about 200 lines) is now plain Rattle and proved total. It cannot panic, overflow, index out of bounds or loop forever, on any input. The rest of the converter (about 1,770 lines) is still in the Rust dialect, so the claim does not cover it yet.
  - Buyers of scraping APIs choose on anti-bot handling, proxies, JavaScript rendering, price and reliability. Rattlecrawl has nothing special on any of those.
- **Domain:** see [Domain recommendation](#domain-recommendation) at the end.

## What exists, and in what state

"Tested" means run in this container. Every test ran against localhost; no real website was fetched, because this environment blocks outbound web hosts.

| Component | Written | Builds | Tested |
|---|---|---|---|
| TypeScript extractor (`crawler/src/extract/convert.ts`) | yes | yes | yes: 10 real pages vs Firecrawl, plus generated hostile inputs (no crash) |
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
| Rattle extractor (`extract/`, about 1,970 lines; Rust dialect, with entity decoding in plain Rattle) | yes | **proved**: memory safety for the whole binary; entity decoding also total | yes: byte-identical to TypeScript on 4,056 inputs, no crashes; the product's 22 tests pass with it as the engine |
| Differential harness, Rattle vs TypeScript (`crawler/src/bench/diff.ts`) | yes | yes | yes, against the proved binary |

22 automated tests pass (`cd crawler && npm test`), both with the TypeScript engine and with the proved Rattle binary.

## Extraction quality and speed

Our output is compared with Firecrawl's `onlyMainContent` Markdown for the same HTML. The score is word-level F1, after link targets and image URLs are stripped (`crawler/scripts/agreement.py`). Firecrawl is the reference here, not ground truth. Most of the remaining gap comes from Firecrawl's own artifacts, such as raw `<td>` HTML left in MDN's Markdown, `<br>` inside table cells, and `_word_` emphasis.

The two engines give identical output, so the F1 column holds for both. TypeScript times are warm and in process. Rattle times include starting a process for each page.

| Page | HTML KB | Ours KB | F1 vs Firecrawl | TypeScript ms | Rattle (proved, O3) ms |
|---|---|---|---|---|---|
| arxiv | 42 | 7.4 | 0.940 | 3.0 | 3.1 |
| effective-go | 153 | 103.3 | 0.997 | 5.2 | 4.9 |
| github-repo | 546 | 22.6 | 0.983 | 9.7 | 8.3 |
| hackernews | 36 | 12.0 | 0.999 | 1.8 | 2.9 |
| mdn | 661 | 52.1 | 0.889 | 14.6 | 9.5 |
| npr-text | 6 | 2.3 | 1.000 | 0.2 | 2.7 |
| paulgraham | 78 | 67.1 | 0.953 | 1.6 | 4.0 |
| python-docs | 83 | 19.2 | 0.990 | 3.1 | 4.2 |
| react-learn | 283 | 16.0 | 0.966 | 6.7 | 6.4 |
| wikipedia | 175 | 46.3 | 0.979 | 6.5 | 4.3 |

- **Throughput:** TypeScript runs at 31–39 MB/s across runs. Rattle's per-call cost is about 2.5 ms of process start plus conversion, so small pages are slower and large ones faster.
- **Webclaw** was not compared quantitatively: its batch output was too large to return through its MCP tool, and it is not on crates.io.
- **Webclaw spot check (arxiv):** Webclaw's Markdown kept arXiv's boilerplate, such as the "Bibliographic Tools", "Demos" and arXivLabs toggles and the BibSonomy and Reddit buttons. Ours and Firecrawl's drop it. That is one page and a qualitative judgement, not a measurement.

## The Rattle part

- **What the port is:** a function-by-function translation of the TypeScript extractor into Rattle's Rust dialect, at `extract/markdown/src/lib.rt`. A CLI, `extract/cli/src/main.rt`, reads HTML on stdin and writes Markdown on stdout.
- **How the product uses it:**
  - The product runs it as a subprocess when `RATTLECRAWL_EXTRACTOR` is set, and falls back to TypeScript if it fails.
  - Every response's `metadata.engine` says which engine ran.
  - `rattlecrawl engine` (and the MCP tool `rattlecrawl_engine`) shows the proof manifest, `crawler/opt/proof.json` (read from beside the binary), only if the hash it records matches the binary in use. Otherwise it says to treat the binary as unverified.
- **The proof run:**
  - 12:05 to 12:42 UTC, 65 Bazel actions, limited to 2 CPUs while the bootstrap kept running.
  - The first run used the bootstrap's stage-2 compiler, the first with the prover. Once the bootstrap finished (12:29 UTC, stages 4 and 5 byte-identical), the proof was run again with the final compiler, `build/rattle`, and passed. Both runs produced the same binary. Rattle's threat model trusts the `rattle` executable rather than verifying it.
  - The proved binary is committed at `crawler/opt/rattlecrawl_extract`, which the Dockerfile copies. Its SHA-256 is recorded in `crawler/opt/proof.json`, with the compiler's and the sources' hashes. A trimmed Bazel log, listing every proof step that ran, is in `extract/proof.log`.
- **What is trusted** (from `rattle/docs/THREAT_MODEL.md`): AnTT's kernel, the compiler's front end, the x86 and Linux models, the `rattle` executable and Bazel. Rattle is a research preview, and its threat model lists known holes in these.
- **Unproved build for quick iteration:** `extract/build-unproved.sh` builds the extractor in seconds with the stage-1 compiler, with no proofs. It reproduces its binary bit for bit.
- **Compiler bootstrap cost:** this is a viability finding in its own right.
  - The README says four to six hours on 12 cores with 32 GiB of memory.
  - This container has 4 cores and 15 GiB, plus 24 GiB of swap that I added.
  - Started at 06:51 UTC. Stage 0 (AnTT, built by Cargo) took 18 minutes and stage 1 took 4 hours 5 minutes (07:10 to 11:15). Stage 2, the first compiler that can prove, took 50 minutes (11:15 to 12:05), and stages 3 to 5 took 24 minutes (to 12:29): 5 hours 38 minutes in all.
  - The first proof run then also proves the logic and the standard library: 37 minutes here.
  - Upstream (`anthropics/rattle`) publishes no releases: no prebuilt compiler and no precomputed proof results. So this cost is Rattle's, not only this sandbox's. Anyone who builds or audits Rattlecrawl's proofs pays about 6 hours once per machine (5 h 38 min here), until upstream ships binaries.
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
| Formally verified extractor | no | no | **yes**: memory safety proved for the whole binary, and entity decoding proved total; output correctness tested, not proved |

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
- **The Docker image** builds and runs. In the container, against a local page, I checked health, auth, scraping with the Rattle engine and its manifest, JavaScript rendering with a screenshot, and MCP over HTTP. Building behind a TLS-inspecting proxy needs its CA passed as a build secret (see the Dockerfile).

## Domain recommendation

**Recommendation: buy it only if you will spend the next few weeks on this.** If you won't, skip it. Confidence: moderate.

- **The money is not the issue.** A .com costs about $10–15 a year. The question is whether there is a business to put on it.
- **What changed overnight:**
  - **One technical risk is retired.** Rattle proved a real 1,950-line parser memory-safe, in 37 minutes once a compiler existed, with no change to the code's behaviour or speed. "A formally verified extractor" is now a true statement about this repository, in that sense.
  - **The risk that matters for the selling point is reduced, not retired.**
    - Making the entity decoder total took about 15 minutes. It needed four loop invariants and four termination measures, and no hand-written lemmas. Breaking the code on purpose (an uncapped value, an off-by-one bound) made the prover refuse it, as it should.
    - The hard part is still ahead. The main converter is one large state machine over a tag stack, and Rattle's guide warns that large functions can exceed the prover's step limit and that some code can't be proved yet. Expect to split it into smaller functions; budget weeks, not days (low confidence).
- **Against:**
  - The market risk is unchanged. The product is a capable self-hosted Firecrawl alternative, but Firecrawl and Webclaw win on what scraping buyers choose by: anti-bot handling, proxies, hosting and reliability.
  - The proved property, memory safety, is one that Rust users already believe they have.
- **For:**
  - Neither Firecrawl nor Webclaw can show a machine-checked proof for its parser. Whether any other scraper can, I have not checked.
  - The angle that would matter to buyers is a parser for untrusted HTML that is *proved never to crash or hang* (`#[total]`). It suits AI-agent builders and security-conscious teams who feed scraped pages to models, and no competitor can match it. It is weeks of proof work.
- **Name risk** (low confidence): "Rattle" is Anthropic's product name. A product named after it could be read as affiliated, or draw a trademark complaint. Check before you spend on branding.
- **If you go ahead, in order:**
  1. Extend `#[total]` from the entity decoder to the tokenizer (tags, attributes, comments), then to the converter's main loop.
  2. Run the scraper against real sites from a normal machine, and test the ChatGPT connector.
  3. Buy the domain and decide on hosting.
