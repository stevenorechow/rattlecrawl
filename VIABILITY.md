# Rattlecrawl: viability report

Status: **morning report**. Last update: 2026-12-19 18:00 UTC. Everything below was measured in this container unless it says otherwise.

## Bottom line

- **The product works, including on real websites.** The scraper (`crawler/`) runs today: a Firecrawl-compatible REST API, a CLI, and an MCP server for Claude and ChatGPT. Its extractor matches Firecrawl's main-content Markdown closely, with a median word F1 of 0.98 across 10 real pages.
- **Side by side with Firecrawl and Webclaw** ([SIDE_BY_SIDE.md](SIDE_BY_SIDE.md)): on the same HTML, rattlecrawl's extraction is slightly behind Firecrawl's (64 of 71 checked facts on a held-out set against 67; 66 after one fix found on that set) and level with Webclaw's on the pages Webclaw fetched. Fetching decided more of the comparison than extraction. In a live run, rattlecrawl fetched 19 of 28 pages through its own fetcher, against Firecrawl's 26 and Webclaw's 22; it lost on Cloudflare, DataDome, YouTube's rate limit and Best Buy, from a data-centre address with no proxy. On the pages it fetched, its extraction matched Firecrawl's (52 of 54 held-out facts against 51), and on a fresh held-out set of 12 new hosts it scored 66 of 69 against Firecrawl's 65 (69 of 69 after a fix for content inside `<aside>` found on that set, with one more boilerplate string; post-hoc, so not counted). **It does not beat both: it fetches the fewest pages of the three** (as first measured; with the later changes below it is second of three). A rerun with the sandbox network fully open changed nothing (19 of 28), because the blocks come from the sites. Live on the 12 fresh hosts it fetched 10 and got every checked fact on those 10 (58 of 58, Firecrawl 54 of 58 on the same pages, 65 of 69 overall). On brand, after reading colours and logos from the rendered page, it is level with Firecrawl on logos (11 of 12) and behind on primary colours (agrees on 7 of 14) across 16 sites. **Rerun through a proxy, on a different machine** (a Mac; the cloud sandbox could not reach the proxy because it blocks ports other than 80 and 443; the TypeScript extractor ran, since the proved binary is Linux-only): 20 of 28, still the fewest of the three. YouTube and GitHub were gained (GitHub not because of the proxy) and Stripe lost, because the proxy provider refuses that host. On the fresh hosts 9 of 12, down from 10, for the same reason (GOV.UK), with 52 of 52 facts on those 9 against Firecrawl's 48. Cloudflare, DataDome and Best Buy blocked it as before. **After two changes made in response** (a retry in the full, windowed browser after a bot check, with nothing disguised, and the proxy used only after a block): 23 of 28, more than Webclaw's 22 and fewer than Firecrawl's 26, and 11 of 12 fresh hosts with 63 of 63 facts on those 11 against Firecrawl's 59. A control showed the proxy was not the cause: the same Mac with no proxy fetched 21 of 28. Measured from a home connection; a check with every request sent through the proxy passed on the four pages tried, but no server deployment has been measured. **Measured since, on 2026-12-20, from a cloud machine at a Google Cloud address** (Linux x86-64, the proved Rattle engine, full-browser retry on under Xvfb, no proxy): **19 of 28, and 19 with the retry turned off, so the 23 does not hold at a data-centre address.** LEGO, AP News and YouTube, fetched from home, were refused there; GitHub was blocked by the test sandbox itself (best case 20). On the fresh hosts 10 of 12, with 58 of 58 facts on those 10. Two held-out sets of 6 and 5 sites were scored before the fixes they prompted: Firecrawl was clearly ahead on the first, and neither tool on the second.
- **The Rattle extractor is proved, and it works.**
  - **It is proved never to crash or hang on any input.** Every function of the HTML-to-Markdown converter (69 functions, 2,235 lines) is `#[total]`: it cannot panic, overflow, index out of bounds or loop forever, on any input, and none has a precondition.
  - **Memory safety is proved for the whole binary:** no out-of-bounds access, use after free or other undefined behaviour, on any input. No axioms are involved, because there is no foreign code.
  - Both come from one `bazel build //cli:rattlecrawl_extract`, run after `bazel clean`. It passed every proof step, including the whole-program verdict, and proved Rattle's logic and the standard library crates it uses in the same build, with no precomputed results.
  - **What is not proved:**
    - That the output is right. The differential test checks that: the proved binary's output is byte-identical to the TypeScript extractor's on 2,056 inputs (the 10 real pages and 18 hostile cases, each in both modes, plus 2,000 random documents of 20–420 fragments), on 648 targeted cases (link resolution, numbered lists, boilerplate classes, asides, nesting past the 512-element limit), and on all 48 saved benchmark pages. It never crashed. Earlier binaries were checked the same way, one of them on 4,056 inputs.
    - Running out of memory or stack. `#[total]` does not cover it; Rattle's threat model says any program may abort then.
    - The 57-line CLI wrapper that reads stdin and writes stdout. It is in Rattle's Rust dialect, which proves memory safety but not totality.
    - Some facts that hold across calls are checked at run time rather than proved, such as "a nesting count is never taken below zero" and "a table's index is within the table list". If one ever failed, the output would change; the process would not crash. No tested input makes one fail. The targeted cases (`npm run targeted`) also ran without aborting on an earlier binary, where those paths were unguarded and a failure would have aborted.
  - **Speed:** the proved binary (O3) is about as fast as the TypeScript extractor, even though each call starts a new process. It is faster on large pages (7.5 ms against 12.9 ms on MDN) and slower on small ones. Making it total did not slow it down.
  - The compiler caught one real bug in the port before any test ran: a function that used another function's variables.
- **The selling point is real, and now it is ours.**
  - "Memory-safe" alone barely separates us from Webclaw, which is written in Rust.
  - "Proved never to crash or hang on any input" does. Neither Firecrawl nor Webclaw makes that claim, and neither Rust's nor TypeScript's compiler checks it. Rust has third-party verifiers (Kani, Verus, Creusot) that could prove a parser panic-free, so a competitor could match it with real effort; whether any scraper has, I have not checked. It is true of this extractor today, with the limits above.
  - Buyers of scraping APIs still choose mostly on anti-bot handling, proxies, JavaScript rendering, price and reliability. Rattlecrawl has nothing special on any of those.
- **Domain:** see [Domain recommendation](#domain-recommendation) at the end.

## What exists, and in what state

"Tested" means run in this container. Every test ran against localhost; no real website was fetched, because this environment blocks outbound web hosts.

| Component | Written | Builds | Tested |
|---|---|---|---|
| Side-by-side runner and checklist (`crawler/src/bench/sbs.ts`, `crawler/bench/sbs/checks.py`) | yes | yes | yes: 28 real pages fetched by Firecrawl and Webclaw, see SIDE_BY_SIDE.md |
| Product data (JSON-LD, gallery images), YouTube video data and caption tracks, the page's `<h1>` when main-content extraction drops it | yes | yes | yes, on real pages' HTML; caption parsing unit-tested; caption download never exercised |
| Reddit threads with comments, through Reddit's JSON endpoint | yes | yes | against a mock |
| Office documents (Word, Excel, PowerPoint) | yes | yes | yes (generated files; also in the Docker image) |
| Bot-check detection, retry in a browser, outbound proxy | yes | yes | against local block pages only |
| Crawl, batch and research jobs saved to disk | yes | yes | yes: a crawl job survives a Docker restart |
| API keys with rate limits and monthly credits; credits shown per MCP call; refunds for failed scrapes | yes | yes | yes (localhost and Docker) |
| OAuth 2.1 sign-in for MCP (dynamic registration, PKCE) | yes | yes | yes (localhost; not with Claude or ChatGPT themselves) |
| Image search (Brave, SearXNG, DuckDuckGo), llms.txt, saved browser profiles, cache (`maxAge`) | yes | yes | against mocks and localhost |
| TypeScript extractor (`crawler/src/extract/convert.ts`) | yes | yes | yes: 10 real pages vs Firecrawl, plus generated hostile inputs (no crash) |
| Scrape: fetch, redirects, charset, size cap, metadata, links, images | yes | yes | yes (localhost) |
| Browser rendering (Playwright): automatic for JavaScript-built pages, screenshots, actions | yes | yes | yes (localhost): rendering, screenshots, and wait, click, write, scroll, screenshot and JavaScript actions |
| Crawl: same site, robots.txt, sitemaps, depth, limit, include/exclude, concurrency | yes | yes | yes (localhost) |
| Map: sitemaps, sitemap indexes, gzip, page links, search filter | yes | yes | yes (localhost; gzip and indexes untested) |
| Batch scrape, crawl jobs with status and cancel | yes | yes | yes (localhost): crawl jobs, and a batch of four URLs including a 404 |
| Change tracking, with a line diff | yes | yes | yes (localhost): "new", then "same", then "changed" with a diff after an edit |
| Brand extraction: name, logo, primary colour, colours, fonts, socials | yes | yes | yes: 16 live sites against Firecrawl's branding (logo the same as Firecrawl's on 11 of 12; primary colour agrees on 7 of 14), a local rendered page, and a bot-check page reported as an error |
| Search: Brave, SearXNG, DuckDuckGo HTML | yes | yes | DuckDuckGo result parsing only; no live provider call |
| LLM extract, summary, research (Claude API, `claude-opus-5-5`) | yes | yes | against a local mock of the API only: there is no API key in this environment |
| REST API: `/v1` (and `/v2`) scrape, batch, crawl, map, search, extract, research, brand, engine | yes | yes | scrape, batch, map, crawl, brand and auth tested |
| MCP over Streamable HTTP (`/mcp`, or `/mcp/<key>` for ChatGPT) | yes | yes | yes: tools listed and called with the official MCP client |
| MCP over stdio (`rattlecrawl mcp`) | yes | yes | yes: tools listed and called |
| Rattle extractor (`extract/`: a 2,235-line converter in plain Rattle and a 57-line CLI) | yes | **proved**: memory safety for the whole binary; the converter also total | yes: byte-identical to TypeScript on 4,112 runs of random and real inputs and 560 targeted cases, no crashes; the product's 22 tests pass with it as the engine |
| Differential harness, Rattle vs TypeScript (`crawler/src/bench/diff.ts`) | yes | yes | yes, against the proved binary |

75 automated tests pass (`cd crawler && npm test`), with the proved Rattle binary, which is now the default engine. The earlier suite also passed with the TypeScript engine.

## Extraction quality and speed

Our output is compared with Firecrawl's `onlyMainContent` Markdown for the same HTML. The score is word-level F1, after link targets and image URLs are stripped (`crawler/scripts/agreement.py`). Firecrawl is the reference here, not ground truth. Most of the remaining gap comes from Firecrawl's own artifacts, such as raw `<td>` HTML left in MDN's Markdown, `<br>` inside table cells, and `_word_` emphasis.

The two engines give identical output, so the F1 column holds for both. TypeScript times are warm and in process. Rattle times include starting a process for each page.

| Page | HTML KB | Ours KB | F1 vs Firecrawl | TypeScript ms | Rattle (proved, O3) ms |
|---|---|---|---|---|---|
| arxiv | 42 | 7.4 | 0.940 | 1.9 | 2.9 |
| effective-go | 153 | 103.3 | 0.997 | 4.0 | 4.0 |
| github-repo | 546 | 22.6 | 0.983 | 9.7 | 5.4 |
| hackernews | 36 | 12.0 | 0.999 | 1.5 | 2.8 |
| mdn | 661 | 52.1 | 0.889 | 12.9 | 7.5 |
| npr-text | 6 | 2.3 | 1.000 | 0.1 | 2.1 |
| paulgraham | 78 | 67.1 | 0.953 | 1.5 | 3.2 |
| python-docs | 83 | 19.2 | 0.990 | 2.4 | 3.3 |
| react-learn | 283 | 16.0 | 0.966 | 7.1 | 4.6 |
| wikipedia | 175 | 46.3 | 0.979 | 4.0 | 4.9 |

- **Timing noise:** these are one run of the shipped binary. Repeated runs of an earlier build moved single pages by up to 60% (MDN's TypeScript time went from 15.4 to 24.2 ms), so read small differences as ties.
- **Throughput:** TypeScript runs at 31–45 MB/s across runs. Rattle's per-call cost is about 2.5 ms of process start plus conversion, so small pages are slower and large ones faster.
- **Webclaw** was not compared quantitatively: its batch output was too large to return through its MCP tool, and it is not on crates.io.
- **Webclaw spot check (arxiv):** Webclaw's Markdown kept arXiv's boilerplate, such as the "Bibliographic Tools", "Demos" and arXivLabs toggles and the BibSonomy and Reddit buttons. Ours and Firecrawl's drop it. That is one page and a qualitative judgement, not a measurement.

## The Rattle part

- **What the port is:** a function-by-function translation of the TypeScript extractor, in `extract/markdown/src/`, all in plain Rattle and `#[total]`: `state.rt` (the state, the tokenizer's main loop, the tag stack and the Markdown writer), `scan.rt` (attributes and end tags), `url.rt` (link resolution), `text.rt` (byte and tag classes, case-insensitive matching), `entities.rt` (character references). `lib.rt` holds the constants. Loop invariants and termination measures are in `extract/markdown/proofs/Invariants.antt`. A CLI, `extract/cli/src/main.rt`, reads HTML on stdin and writes Markdown on stdout.
- **What making it total took:**
  - 69 functions, with 55 loops that each needed an invariant and a termination measure. No goal needed a hand-written lemma, none hit the prover's step limit, and none was reported as unprovable.
  - Restructuring, with the output unchanged:
    - Two nested loops became one (`is_boilerplate`, and the path-segment loop in link resolution).
    - A sentinel value became an index, and decimal printing divides by place values instead of filling an array.
    - Every function cuts a range that runs past the input at its end, instead of having a precondition.
    - The tag stack became a fixed array of 512 frames, so an index below 512 is in bounds whatever other functions did to the state.
    - Nesting counts change through `inc` and `dec`, which stop at the ends of their range.
    - Where a loop counter lived in the shared state, it moved to a local, so the prover can see it fall.
    - `find`, `find_end_tag` and `parse_attrs` promise that their result is not before their start, which the main loop needs to end.
  - The differential test, rerun after each step, found no change in output.
  - The prover checks the proofs for real: weakening an invariant, removing a bound check, or introducing an uncapped value or an off-by-one bound on purpose each made the full build fail with the goal that was no longer provable.
  - Time: about 70 minutes of wall-clock time, from 12:54 to 14:03 UTC by file timestamps. The helpers that work on one range of the input went quickly. The state machine took a probe, which found 68 open goals about facts that hold across calls, and then one rewrite that guards them.
- **How the product uses it:**
  - The product runs it as a subprocess by default (the binary ships at `crawler/opt/rattlecrawl_extract`), and falls back to TypeScript if it fails. `RATTLECRAWL_EXTRACTOR=none` forces TypeScript.
  - Code that adds to the Markdown after the converter runs is outside the proof: the restored `<h1>`, product and video sections, and transcripts. Responses list those sections in `metadata.appended`. Reddit threads come from Reddit's JSON, not the converter, and say so in `metadata.source`.
  - Every response's `metadata.engine` says which engine ran.
  - `rattlecrawl engine` (and the MCP tool `rattlecrawl_engine`) shows the proof manifest, `crawler/opt/proof.json` (read from beside the binary), only if the hash it records matches the binary in use. Otherwise it says to treat the binary as unverified.
- **The proof runs:**
  - The first proof ran from 12:05 to 12:42 UTC, with the bootstrap's stage-2 compiler (the first with the prover), on 2 CPUs while the bootstrap kept running.
  - The bootstrap finished at 12:29 UTC, with stages 4 and 5 byte-identical. Every later proof used that final compiler, `build/rattle`. Rattle's threat model trusts the `rattle` executable rather than verifying it.
  - The shipped binary's proof is a full build after `bazel clean`: 65 actions, about 11 minutes on 3 jobs, so every step (the logic, the standard library and the extractor) ran in that one build. Bazel had no disk or remote cache.
  - Rebuilding an unchanged tree from clean gave the same binary, bit for bit.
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
| Page actions: click, type, scroll, wait, JavaScript | yes | no | tested on localhost |
| Crawl with robots.txt and sitemaps | yes | yes | yes, tested |
| Map | yes | yes | yes, tested |
| Batch scrape | yes | yes | tested on localhost |
| Search, including images | yes (own index and partners) | yes | written, tested against mocks; needs a Brave key or a SearXNG instance for reliable results |
| LLM JSON extraction with a schema | yes | yes | written, tested against a mock (needs an Anthropic key); missing values come back null, not 0 |
| Summaries | yes | yes | written, tested against a mock |
| Deep research | yes | yes | written, tested against a mock |
| Change tracking | yes | no | tested on localhost |
| Brand extraction | yes, best of the three on Stripe | yes, but no colours or logo on Stripe | level with Firecrawl on logos, behind on primary colours (16 live sites); reads the rendered page |
| Product data, YouTube captions, Reddit threads | yes, except Reddit (refused) | yes | product data on real pages; Reddit against a mock; caption download never exercised |
| PDF documents | yes | partial | yes, tested (text through pdf.js; no OCR, tables or layout) |
| Office documents (Word, Excel, PowerPoint) | yes | partial | yes, tested (not legacy .doc, .xls, .ppt) |
| Anti-bot handling, residential proxies, CAPTCHA | yes | partial | **partial**: detects bot checks and retries in a browser, through your own proxy if set; no CAPTCHA solving. Tested on real sites with a rotating proxy: YouTube was fetched (also fetched from the same machine without the proxy) and none of the Cloudflare or DataDome checks passed. With the optional full-browser retry, Cloudflare's check passed on 3 of 4 sites; DataDome on none |
| Hosted service, accounts, billing, dashboard | yes | yes | API keys, rate limits and monthly credits; **no** hosting, billing or dashboard |
| Credits shown per MCP call | no | no | yes, tested |
| MCP for Claude | yes | yes | yes, tested over stdio and HTTP |
| MCP for ChatGPT | yes | yes | yes, via OAuth or `/mcp/<key>` (see below); not tested with ChatGPT itself |
| Formally verified extractor | no | no | **yes**: memory safety proved for the whole binary, and the converter proved never to crash or hang; output correctness tested, not proved |

## Connecting to Claude and ChatGPT

- **Claude:**
  - claude.ai custom connectors accept an API key sent as `Authorization: Bearer`, which matches `RATTLECRAWL_API_KEY`. Source: Claude's help article "Get started with custom connectors using remote MCP".
  - Claude Desktop and Claude Code can also run `rattlecrawl mcp` locally over stdio.
- **ChatGPT:**
  - OpenAI's custom MCP guide lists OAuth, no authentication, or both. It does not offer an API-key header.
  - The server therefore also accepts the key in the path, `/mcp/<key>`, so ChatGPT can connect in "No authentication" mode. Firecrawl's hosted MCP uses the same pattern.
  - The drawback: the key appears in URLs and in logs.
  - OAuth 2.1 is now built as well: clients register themselves, the user pastes their rattlecrawl API key on the sign-in page, and the client gets a token for that key. It is tested on localhost, not with ChatGPT or claude.ai.

## Known gaps and risks

- **Run against real sites once:** 28 pages fetched live, 10 at a time (see SIDE_BY_SIDE.md). Bot-check retries in a browser ran and did not pass Cloudflare or DataDome. **Still never run against real services:** all three search providers, every LLM path, Reddit's JSON endpoint (refused this address; the browser fallback worked), YouTube caption downloads, a residential proxy, and ChatGPT itself. **Since run:** a rotating proxy, from a Mac (20 of 28; SIDE_BY_SIDE.md, "Rerun through a proxy"). YouTube's caption download was reached for the first time and came back empty.
- **Run against real services from a Mac on 2026-12-19, later the same day:**
  - **The local MCP server, end to end**, started over stdio the way Claude starts it: 17 tools listed; `rattlecrawl_scrape` (a plain page, and LEGO through the full-browser retry in 20 s), `rattlecrawl_map`, `rattlecrawl_brand` (Stripe, primary #533afd), `rattlecrawl_engine` and `fetch` all returned results.
  - **Crawl:** 4 pages of paulgraham.com, all HTTP 200. This exposed a bug, now fixed: the command-line tool exited before long output had been written, so `crawl --json` piped to another program was cut off at about 57 KB.
  - **Keyless search does not work.** DuckDuckGo answered with HTTP 202 and a bot-check page, and rattlecrawl returned an empty list as if there were no results. It now reports the refusal and says to set `BRAVE_API_KEY` or `SEARXNG_URL`. Rattlecrawl does not try to get round that check. So search needs a provider key; Brave and SearXNG are still tested only against mocks.
  - **The proved binary needs a 2013-or-later x86-64 CPU.** Run under QEMU's CPU models in a Linux container on this Mac, `opt/rattlecrawl_extract` (0003b800) stopped with an illegal-instruction signal on Nehalem, Sandy Bridge and Ivy Bridge and ran on Haswell, Broadwell, Skylake, Ice Lake, EPYC and EPYC-Milan. So it needs the AVX2 generation of instructions; nearly all current cloud machines have it, but an older or budget host would not. It also failed under Apple's Rosetta, so the x86-64 image on an Apple-silicon Mac uses the TypeScript engine. On a CPU that cannot run it, rattlecrawl falls back to TypeScript and `rattlecrawl engine` says so. On the emulated Haswell the engine self-test agreed, and the binary matched the TypeScript extractor byte for byte on 336 fixture and generated inputs and 648 targeted cases, with no errors. Emulation says nothing about speed.
  - **Still never run against real services:** Brave and SearXNG search, every LLM path, Reddit's JSON endpoint and ChatGPT itself.
- **OAuth state grows without bound:** registered clients and issued codes are kept in memory with no limit, so a public deployment needs a cap or expiry first.
- **DNS rebinding:** the private-address guard resolves DNS separately from the fetch. Rebinding could get past it, so a hosted deployment should also restrict egress at the network level.
- **Jobs are saved to disk but run in one process:** a crawl survives a restart if it had finished (one still running is reported as interrupted), and jobs do not scale beyond one process.
- **The private-address check resolves DNS itself:** behind a proxy that resolves names for its clients, as in this container, that lookup can fail before the request is sent.
- **Fallback model on refusal:** LLM calls send `fallbacks: "default"` (the server-side fallback beta). If Claude declines a request, the API retries it on a fallback model.
- **The Docker image** builds and runs. In the container, against a local page, I checked health, auth, scraping with the Rattle engine and its manifest, JavaScript rendering with a screenshot, and MCP over HTTP. I repeated the check with the binary shipped then (77294ff7), and again with the current one (905adc07, which adds MediaWiki's banner class to the boilerplate list; the image runs the Rattle engine, drops the banner and resolves the same link): the image reports the Rattle engine and its manifest, resolves a relative link (`../x/./y?q=1`) correctly, and lists all 14 MCP tools. A rebuild at commit 1ed4fe39d passed the same checks plus page actions on a page whose CSP blocks `eval`, and `docker stop` took 0.1 s. A last rebuild at 34ecf4c61 passed: health and auth, the Rattle engine with its manifest, product data and link resolution on a local page, a Word document, OAuth metadata, 17 MCP tools with credits reported per call, and a crawl job read back after `docker restart` from a mounted volume. A rebuild with the current binary (0003b800, which keeps asides inside the main content unless they are mostly links) passed too. On a local recipe page the image reports the Rattle engine and keeps the ingredient list in an `<aside>`. It drops a link-list aside and a sidebar outside `<main>`, and it refuses the private address until `RATTLECRAWL_ALLOW_PRIVATE=1` is set. Building behind a TLS-inspecting proxy needs its CA passed as a build secret (see the Dockerfile).

## Domain recommendation

**Recommendation: don't buy it yet.** Buy it only if a rerun through a residential proxy brings rattlecrawl's live fetch rate close to Firecrawl's (26 of 28), and you will then spend weeks on hosting and anti-bot work. **That rerun has now happened and did not: 20 of 28 through the proxy, against 19 without, and one of the two gained pages (GitHub) was not the proxy's doing.** So the recommendation stood at that point. **Since then the fetch rate has reached 23 of 28 by another route (the full-browser retry), which passes Webclaw and leaves Firecrawl 3 pages ahead.** That moves the product from last of three to second on fetching, with extraction level or slightly ahead on the pages it gets. It does not yet change the recommendation, for two reasons: the result is from a desktop on a home connection, not a server; and the pages still lost (DataDome, Best Buy) are refused in every undisguised browser tried, so there is no honest step left to add for them (how Firecrawl gets them is not known). On 20 new bot-protected hosts chosen blind, the retry raised fetches from 6 to 10. Measure it on a real server before deciding. **Measured on 2026-12-20 from a data-centre address with no proxy: 19 of 28, the same with the full-browser retry on or off** (SIDE_BY_SIDE.md, "From a data-centre address, full-browser retry on"). The retry passed Cloudflare's check nowhere from that address. So on a server without a proxy rattlecrawl is last of the three on fetching again, and the recommendation stands. Not yet measured: a server with the full-browser retry and a residential proxy used after a block.

**Where it stands now, in one place:**

- **As a tool you run yourself, it is usable today at no running cost.** With default settings and no proxy it fetched 23 of 28 pages and 11 of 12 fresh hosts, on a Mac and again inside the Linux Docker image, at the default 30 s timeout. That holds for a home connection only: from a data-centre address the same defaults fetched 19 of 28 and 10 of 12 (2026-12-20). Extraction on the pages it gets is level with or slightly ahead of Firecrawl's, and YouTube pages now come back with their transcript, which Firecrawl's did not in these runs.
- **As a hosted service competing with Firecrawl, it is not shown yet.** Firecrawl fetched 26. No data-centre deployment has been measured, and the LLM features (extract, summarize, research) have never run against the real API.
- **The cheap hosted shape is clear:** the Docker image on one small server (the container used under 1 GB of memory at 10 pages at a time), with a pay-per-megabyte proxy that is touched only for pages blocked directly. On such a server without the proxy the measured rate is 19 of 28 (2026-12-20), so this shape depends on the proxy step, which has not been measured on a server. The domain costs little, but nothing measured so far shows a product that beats the incumbents on what buyers choose by. Confidence: moderate.

- **The money is not the issue.** A .com costs about $10–15 a year. The question is whether there is a business to put on it.
- **What the side-by-side test adds** ([SIDE_BY_SIDE.md](SIDE_BY_SIDE.md)):
  - Extraction is competitive, not better: level with Firecrawl and Webclaw.
  - Fetching is where it loses. Live, it failed 9 of 28 pages (Firecrawl 2, Webclaw 6), mostly to bot protection. Anti-bot capability is what scraping buyers pay for, and it is the part Rattle does nothing for.
- **What changed overnight:**
  - **The technical risk is retired.** Rattle proved a real 2,235-line HTML converter memory-safe and total, with no change to its output or speed. That took about 70 minutes of work once a compiler existed, and 11 minutes per clean proof. "An HTML extractor proved never to crash or hang on any input" is now a true statement about this repository, with the limits listed at the top.
  - What remains is product and market risk, not proof risk.
- **Against:**
  - The market risk is unchanged. The product is a capable self-hosted Firecrawl alternative, but Firecrawl and Webclaw win on what scraping buyers choose by: anti-bot handling, proxies, hosting and reliability.
  - The guards trade one failure for another. Before, an abort fell back to TypeScript and gave correct output. Now, if a guarded fact were ever false, the output would differ silently. What the proof adds is that no unguarded path remains.
  - Totality is a strong engineering property, but buyers may not pay for it: the TypeScript extractor already falls back gracefully, and a crash in a scraper costs one page, not a breach.
- **For:**
  - Neither Firecrawl nor Webclaw can show a machine-checked proof for its parser. Whether any other scraper can, I have not checked.
  - The claim buyers can understand, *proved never to crash or hang on untrusted HTML*, is now true. It suits AI-agent builders and security-conscious teams who feed scraped pages to models, and it takes real work to copy: a Rust competitor would need to verify its parser with a tool such as Kani or Verus.
- **Name risk** (low confidence): "Rattle" is Anthropic's product name. A product named after it could be read as affiliated, or draw a trademark complaint. Check before you spend on branding.
- **If you go ahead, in order:**
  1. Rerun the live side-by-side through a residential proxy to see how much of the fetch gap that closes, and test the ChatGPT connector. (The proxy rerun is done: the gap to Firecrawl went from 7 pages to 6. The ChatGPT connector is still untested.)
  2. Check the name and trademark question.
  3. Buy the domain and decide on hosting. Write the claim exactly: the converter is proved never to crash or hang, excluding running out of memory; output is tested against the TypeScript extractor, not proved.
