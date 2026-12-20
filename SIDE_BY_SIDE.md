# Side-by-side: rattlecrawl, Firecrawl and Webclaw

Measured on 2026-12-19 in this container. Short version:

- **Fetching (live run, added after the sites were allowed):** rattlecrawl fetched **19 of 28** pages through its own fetcher, against Firecrawl's 26 and Webclaw's 22. It lost on bot protection: Cloudflare (LEGO, AP News), DataDome captchas (G2, Etsy), YouTube's rate limit, and two Best Buy timeouts. A later look showed the LEGO and AP News challenges could not have passed here: the browser had to load Cloudflare's challenge script from `challenges.cloudflare.com`, and this sandbox's proxy refused that host. One more failure, GitHub, was this sandbox's proxy, not GitHub. Rattlecrawl ran from a cloud data-centre address with no proxy, which is how a self-hosted install runs by default; Firecrawl and Webclaw run on their own infrastructure.
- **Fetching through a proxy (added later the same day, on a different machine):** with `RATTLECRAWL_PROXY` set to a rotating proxy, rattlecrawl fetched **20 of 28**, on the first attempt and after the retry. That is still fewer than Firecrawl (26) and Webclaw (22). It gained GitHub and YouTube and lost Stripe. GitHub's gain is not due to the proxy (the earlier 403 was the cloud sandbox's gate), and Stripe was lost because the proxy provider refuses to carry stripe.com. On the 12 fresh hosts it fetched 9, one fewer than without the proxy, because the provider refuses GOV.UK too. Cloudflare, DataDome and Best Buy blocked it exactly as before. See "Rerun through a proxy" below.
- **Fetching after two changes made in response (same day, same Mac):** **23 of 28**, first attempt and after the retry, which is more than Webclaw (22) and fewer than Firecrawl (26). On the 12 fresh hosts, 11. The changes are a retry in the full browser after a bot check, and using the proxy only after a block. A control run showed the proxy was not what helped: with no proxy at all the same Mac fetched 21 of 28. See "Direct first, full browser, then proxy" below. These numbers are from a home connection. They were first measured on a Mac desktop and then repeated inside the Linux Docker image, with the same result; no data-centre server has been measured.
- **Extraction on a fresh held-out set** (12 new hosts, checklist frozen before any tool ran): rattlecrawl 66 of 69 facts, Firecrawl 65 of 69; boilerplate 12 against 11. Level. A fix found on that set (asides inside the main content) brings rattlecrawl to 69 of 69 with 13 boilerplate strings, but that is post-hoc.
- **Extraction from the same HTML:** on a held-out set whose checklist was written by someone who never saw any tool's output, **rattlecrawl scored 64 of 71 facts and Firecrawl 67**, with 6 boilerplate strings against Firecrawl's 4. After one general fix, found on that set and described below, rattlecrawl scored 66. On the 9 pages Webclaw fetched, rattlecrawl and Webclaw tie at 51 of 54 once Webclaw's separately returned title is counted (49 without it).
- **Extraction on the pages rattlecrawl fetched itself:** 52 of 54 facts on the 9 held-out pages, against Firecrawl's 51 on the same pages.
- **The claim "beats both" is not supported.** Rattlecrawl fetches the fewest pages of the three, is level with Firecrawl and Webclaw on extraction, and on brand is level with Firecrawl on logos but behind on primary colours (see Brand results).

## Method

- **Pages:** two sets.
  - The **development set** has 15 URLs: the ones from the user's own review (Costco, Best Buy, LEGO, G2, YouTube, Stripe, Reddit) plus Wikipedia, Paul Graham, Python docs, React docs, NPR, Hacker News, GitHub and arXiv. I wrote its checklist (`crawler/bench/sbs/checks.py`) after seeing the tools' output, and the product, video and brand code was built against these pages. Treat its scores as tuned.
  - The **held-out set** has 13 URLs, chosen and checked by a separate agent: a Best Buy product, a Costco product, an AP News article, a Martin Fowler essay, an MDN reference page, a Stack Overflow question, a Shopify store product (Allbirds), docs.rs, a second Wikipedia article, two recipe sites, an Etsy listing and the arXiv PDF of "Attention Is All You Need". It wrote the checklist from each page's raw HTML (for the PDF, from `pdftotext`), confirmed every string in the page's visible text, and froze it before it called Webclaw and before rattlecrawl ran. It never opened Firecrawl's Markdown. Two URLs were swapped before freezing because the page had gone (a Costco 404, an Allbirds redirect).
- **Fetching:** Firecrawl through its MCP batch job tool (scrape, `onlyMainContent`, with `rawHtml`); Webclaw through its MCP `scrape` tool. A failure was retried once.
- **Extraction:** rattlecrawl ran on Firecrawl's `rawHtml` for each page, with the proved Rattle converter (`crawler/src/bench/sbs.ts`). For the PDF it ran the product's own PDF path on the PDF file. Webclaw's Markdown came from its own fetch, so its extraction scores are on a different input and are not directly comparable.
- **Files:** the held-out URLs, checklist and its caveats are in `crawler/bench/sbs/heldout/`. Page content is not in git.
- **Scoring:** each page has "must" facts a reader needs (a title, a price, a SKU, a key sentence) and "noise" strings that should not be in main-content Markdown (cookie banners, newsletter boxes, other products). Matching ignores Markdown link and emphasis syntax. `python3 -I crawler/bench/sbs/checks.py DIR [checks.json]` scores every tool's Markdown.

## Fetch results

| Set | Firecrawl | Webclaw | rattlecrawl |
|---|---|---|---|
| Development (15) | 14: Reddit refused ("URL is blocked by Firecrawl policy") | 12: Best Buy HTTP 500 (twice), G2 bot challenge (HTTP 502), YouTube HTTP 502 | 10: Cloudflare challenge on LEGO; DataDome captcha on G2 (first reported as Cloudflare: G2 serves DataDome through Cloudflare, now detected correctly); YouTube redirected to Google's "unusual traffic" page (HTTP 429); Best Buy timed out at 60 s; GitHub refused by this sandbox's proxy |
| Held-out (13) | 12: Allrecipes refused (same policy error) | 10: Best Buy HTTP 500 (twice), Costco timed out (twice), Etsy bot challenge | 9: Cloudflare challenge on AP News; DataDome on Etsy; Allrecipes HTTP 402 (the publisher refuses this address); Best Buy timed out at 60 s |
| Total (28) | 26 | 22 | 19 (20 of 28 would be the best case, if GitHub, blocked here by the sandbox, had worked) |

- Webclaw fetched both pages Firecrawl refused (Reddit, with comments, and Allrecipes).
- Rattlecrawl fetched Reddit, which Firecrawl refused, and the Costco product, on which Webclaw timed out. Reddit's JSON endpoint refused this address (HTTP 403), so rattlecrawl fell back to rendering the page in a browser, which passed Reddit's JavaScript check and returned the post and its 4 visible comments. Webclaw returned the same post and 4 comments.
- **Rattlecrawl's run:** all 28 pages, 10 at a time, with one retry for each failure, as for the other two (`crawler/bench/sbs/live/`, results in `results-2026-12-19.json`). Each failure came back as a clear per-page error with the blocking vendor named; none was caused by running 10 at once. Pages that needed no browser took 0.2–2.1 s; pages rendered in a browser took 11–23 s. Retries failed the same way.
- **Rerun with the current code** (after the timeout fallback, the DataDome fix and binary 905adc07; `results-2026-12-19-rerun.json`): again 19 of 28, with the same 9 failures. An intermediate rerun exposed a bug: Stack Overflow, unblocked by the browser while 10 pages ran at once, came back "ok" with no text, because the page was read before the document reloaded after the check. The renderer now waits up to 5 s for an empty page to fill, and a page with no text carries a warning; in the final rerun Stack Overflow returned the full question.
- **Rerun with the sandbox network unrestricted** (`results-2026-12-19-unrestricted.json`, binary 0003b800): still 19 of 28, with the same 9 failures. Opening the network changed nothing, because every block except GitHub's comes from the site, refusing a data-centre address: DataDome, Cloudflare challenges, YouTube's 429, Allrecipes' 402 and Best Buy's hang. GitHub's 403 is this sandbox's own gate: its body is the sandbox's message about repository access, so GitHub never saw the request. That failure is a property of the test machine, not the product, but it stays in the count.
- **Live fetch on the 12 fresh hosts** (`fresh/live-2026-12-19.json`, same binary, post-hoc aside fix included): rattlecrawl fetched 10 of 12; Britannica and the Raspberry Pi forum served Cloudflare challenges. It scored 58 of 69 facts, which is every fact on the 10 pages it fetched. Firecrawl, from its own fetch, scored 65 of 69, and 54 of 58 on the same 10 pages. So when rattlecrawl gets the page its extraction is at least as good, and on this run better; what it loses on is getting past bot checks.
- **Extraction rerun with binary 905adc07** on the saved held-out HTML: unchanged, 66 of 71 (the Wikipedia article in that set has no maintenance banners).
- Rattlecrawl detects these blocks and retries in a browser, but it does not solve challenges and had no proxy configured. With a residential proxy (`RATTLECRAWL_PROXY`) the result could differ; that was not tested in the runs above. It was tested afterwards; see the next section.

### Rerun through a proxy

Run on 2026-12-19, after everything above, on a different machine. The numbers above are unchanged and stay as the no-proxy baseline.

- **Why a different machine:** the cloud sandbox used for the baselines refuses every direct outbound port except 80 and 443, and the proxy listens on another port, so nothing there could reach it.
- **The machine:** a Mac (macOS 27.0, Apple silicon), Node 23.6, Playwright's Chromium 153, on a home internet connection.
- **The extractor engine was TypeScript, not the proved Rattle binary.** The committed binary runs only on x86-64 Linux. Every page that reached extraction reports `engine: typescript` (the PDF says `none`, as before; pages that failed before extraction report nothing). The two engines gave byte-identical output in the differential test. One fault found: on this Mac `rattlecrawl engine` still prints `"active": "rattle"`, although its own self-test fails to start the binary; the per-result field is the one to trust. (Fixed afterwards: the command now reports `typescript` when the binary cannot be started.)
- **So three things changed at once:** the machine, its network and the proxy. A difference from the baseline cannot be put down to the proxy alone, and no run without the proxy was made on this machine to separate them. Only the two hosts the proxy refused (below) are certainly the proxy's doing.
- **Proxy check first:** one request without the proxy and four through it, to an address-echo service. The proxy's exit addresses were not this machine's. Two plain fetches in one process left from the same exit; two browser renders left from two others. So three exits in four requests. Whether those exits are residential was not verified.
- **No stealth was used:** no fingerprint changes, no made-up user agent, no challenge solving. Plain requests carry rattlecrawl's own user agent. A browser retry after a bot check uses the browser's default user agent (for the headless build that says `HeadlessChrome`), as it did in the baseline runs.

| Set | No proxy, cloud sandbox | With the proxy, on the Mac: first attempt | After one retry |
|---|---|---|---|
| 28 pages | 19 | 20 | 20 |
| 12 fresh hosts | 10 | 9 | 9 |

For comparison, on the 28 pages Firecrawl fetched 26 and Webclaw 22; on the fresh hosts Firecrawl fetched 12.

**What changed on the 28 pages:**

- **GitHub: now fetched. Not due to the proxy.** The baseline's 403 came from the cloud sandbox's own gate, which this machine does not have.
- **YouTube: now fetched with the proxy on this machine**, rendered in the browser, with the video's details. The baseline got Google's "unusual traffic" page. The caption download came back empty (HTTP 200, no content), so there is still no transcript.
- **Stripe: lost.** The proxy answered the tunnel request for stripe.com with HTTP 403, both times. The proxy provider blocks that host; Stripe never saw the request. Without the proxy Stripe was fetched.

**What still fails, and why (8 of 28):**

| Page | Cause |
|---|---|
| LEGO | Cloudflare challenge, not passed in the browser. In the baseline the sandbox blocked Cloudflare's challenge script, so that result said nothing; here the proxy does carry `challenges.cloudflare.com` (checked directly: HTTP 200), and the challenge still did not pass. |
| AP News | Cloudflare challenge, the same. |
| G2 | DataDome captcha. |
| Etsy | DataDome captcha. |
| Best Buy (2 pages) | No answer to the plain request through the proxy. The browser's request then ended in `net::ERR_HTTP2_PROTOCOL_ERROR` after about 30 s. |
| Allrecipes | Timed out at 30 s, then HTTP 402 on the retry. The publisher refuses automated access; respected. |
| Stripe | Refused by the proxy provider, as above. |

**The 12 fresh hosts:** 9 fetched. Britannica and the Raspberry Pi forum served Cloudflare challenges, as in the baseline. GOV.UK was lost the same way as Stripe: the proxy answered the tunnel request with HTTP 403. On the 9 pages fetched, rattlecrawl got 52 of 52 facts with 8 boilerplate strings. Firecrawl's committed scores on the same 9 pages are 48 of 52 with 9 (its Markdown was not on this machine, so it was not rescored). Over all 12 pages that is 52 of 69 for rattlecrawl against Firecrawl's 65.

**Proxy traffic:** between about 5 MB and about 37 MB for all four runs (both sets and their retries).

- The lower figure, 4.8 MB, is exact for the requests Node made itself, measured on its sockets to the proxy. It leaves out the browser, which loads scripts, styles and images as well as the page.
- The upper figure, 36.7 MB, is everything the Mac sent and received on its network interface during the runs, other programs included.
- Neither figure includes the proxy check (4 small requests) or 5 single diagnostic requests made to find the causes above.
- The proxy dashboard's own figure was not available when this was written.

Results: `crawler/bench/sbs/live/results-2026-12-19-proxy.json` and `crawler/bench/sbs/fresh/live-2026-12-19-proxy.json`. Extract, summarize and research were not run against the real API: no `ANTHROPIC_API_KEY` was set.

### Direct first, full browser, then proxy

Run later on 2026-12-19, on the same Mac as the proxy rerun, after its result. Two controls came first, then two changes to the product, then a rerun.

**Control 1: the same Mac with no proxy fetched more than with it.** 21 of 28, and 10 of the 12 fresh hosts, in one attempt. Every page the proxy had fetched came back directly too, YouTube included, and Stripe and GOV.UK came back as well. So on a home connection the proxy added nothing and cost two pages. YouTube's failure in the cloud baseline was about the data-centre address.

**Control 2: the remaining blocks depend on the browser build, not the address.** The 7 pages still blocked were loaded directly in three unmodified browsers:

| Browser | LEGO, AP News, Britannica (Cloudflare) | Raspberry Pi forum (Cloudflare) | G2, Etsy (DataDome) | Best Buy |
|---|---|---|---|---|
| Playwright's headless shell (what rattlecrawl used) | blocked | blocked | blocked | protocol error |
| Full Chromium, headless | blocked | blocked | blocked | protocol error |
| Full Chromium with a window | **passed** | blocked | blocked | protocol error |

`navigator.webdriver` was read on LEGO in both full Chromium runs and was true in each. The headless run's user agent said `HeadlessChrome`; the windowed run's is Chromium's own for that mode, without the word "Headless". That difference is probably what the check keys on, which is the point of the retry: it exists to pass checks that refuse the headless build. Whether that fits a "no stealth" rule is a judgment; it is off by default for that reason.

**The two changes** (`crawler/README.md`, "Proxies" and "Bot checks"; both were off by default when the runs below were made and are the defaults now, see "Defaults, and the Docker image on Linux"):

- **`RATTLECRAWL_FULL_BROWSER=1`:** after a bot check that the headless browser did not pass, the page is tried once in full Chromium with a window. Nothing is spoofed: no fingerprint changes, no altered user agent, no challenge solving or clicking, and the browser still declares that it is automated.
- **`RATTLECRAWL_PROXY_MODE=fallback`:** each page is asked for directly, and through the proxy only after a bot check, a rate limit, a timeout or a network failure. A plain refusal such as Allrecipes' 402 is not retried.

Both are general mechanisms, but they were chosen after seeing these pages fail, so the 28-page result is no longer blind. The fresh set's result is closer to blind: its pages played no part except Britannica and the forum in control 2.

**Rerun with both on:**

| Set | Cloud, no proxy | Mac, proxy always | Mac, no proxy | Mac, both changes: first attempt | After one retry | Firecrawl | Webclaw |
|---|---|---|---|---|---|---|---|
| 28 pages | 19 | 20 | 21 | 23 | 23 | 26 | 22 |
| 12 fresh hosts | 10 | 9 | 10 | 11 | 11 | 12 | not run |

- **Gained over the no-proxy control:** LEGO, AP News and Britannica, all three directly, through the full browser. No page was gained through the proxy: it was tried on G2, Etsy, Best Buy and the forum and failed on each.
- **Content of the gained pages:** LEGO 5 of 5 checks on the development checklist, gallery images included; AP News 5 of 6 held-out facts; Britannica 5 of 5.
- **Fresh hosts:** 63 of 63 facts on the 11 pages fetched, with 10 boilerplate strings. Firecrawl's committed scores on the same 11 are 59 of 63 with 11. Over all 12, rattlecrawl 63 of 69 and Firecrawl 65.
- **Still failing (5 of 28):**

| Page | Cause |
|---|---|
| G2, Etsy | DataDome captcha, in every browser and through the proxy. Rattlecrawl does not solve captchas. |
| Best Buy (2 pages) | No answer to any plain request from this address, `curl` and `robots.txt` included. Browser requests end in `net::ERR_HTTP2_PROTOCOL_ERROR`, directly and through the proxy. Whether Best Buy refuses this address or every such client was not determined. |
| Allrecipes | HTTP 402. The publisher refuses automated access; respected. |

  On the fresh hosts, the Raspberry Pi forum's Cloudflare check passed in no browser.
- **Proxy traffic in fallback mode:** 92 KB of plain requests over all four runs, against 4.8 MB in always mode, plus the rendered retries of the four blocked pages (not measured).
- **Proxy traffic of everything after the first proxy rerun:** about 0.4 MB of plain requests (the fallback runs, their repeats at two timeouts, and the all-proxy check below), plus browser traffic that was not measured: the blocked pages' retries in each run and four full pages in the all-proxy check. A few tens of megabytes at most. The dashboard has the exact figure.
- **Cost in time, and a fault fixed:** in that run a page that stayed blocked took about 100 s against a 60 s timeout, because each step got a fresh budget. The whole scrape now has one deadline, shared by the steps, and a step is skipped with a warning when too little is left. Rerun after the fix: **23 of 28 and 11 of 12 again, at a 60 s timeout and at the default 30 s.** At 30 s the full-browser pages took 13 to 16 s and a page that stayed blocked ended at 27 to 30 s. Pages that need no browser were unaffected (0.1 to 5 s).

**Does this hold off a home connection?** Partly tested. With every request sent through the proxy (`always` mode, so no page saw the Mac's own address) and the full browser on, LEGO, AP News, Britannica and YouTube were all fetched in one run. That is four pages on one proxy provider's exits, not a server deployment, and the LEGO address in that check lacked the benchmark URL's `?age-gate=grown_up` parameter (the page came back the same length). Not tested at that point: a Linux server with Xvfb and the Docker image's full-browser path (both tested since, below), and still not tested: more than 10 windowed browsers at once.

**Defaults, and the Docker image on Linux.** Both changes are now the defaults: the proxy, if one is set, is used only after a block, and the full-browser retry runs wherever there is a display. Two more runs, each with nothing configured, no proxy and the default 30 s timeout:

| Set | Mac, directly | Docker image (Linux arm64, Xvfb) |
|---|---|---|
| 28 pages | 23 | 23 |
| 12 fresh hosts | 11 | 11, with 63 of 63 facts on those 11 |

- **The image needed a fix first.** Started through `xvfb-run`, the server never came up: as a container's first process `xvfb-run` starts the display and then waits for ever. The image now starts Xvfb itself (`crawler/scripts/docker-start.sh`). Found by running it, which is why the earlier "untested" mattered.
- **In the container** LEGO, AP News and Britannica were unblocked by the full browser, as on the Mac, and the same five pages failed.
- **Memory:** the container used about 520 to 780 MB while and after running 10 pages at a time.
- **Limits of this test:** the container ran in a VM on the same Mac, so it had the same home address. It shows the Linux and Xvfb path works. It does not show what a data-centre address gets; there the proxy-after-block step is expected to matter (YouTube, in the cloud baseline), and that combination is tested only as described above. (A data-centre address with the full-browser retry and no proxy was measured on 2026-12-20: 19 of 28. See "From a data-centre address, full-browser retry on".)
- **Engine:** TypeScript again. The proved binary is x86-64 and this VM is arm64.

Results: `crawler/bench/sbs/live/results-2026-12-19-docker-linux.json` and `crawler/bench/sbs/fresh/live-2026-12-19-docker-linux.json`.

**Three later additions** (same day, same Mac; rerun with defaults, no proxy, 30 s: again 23 of 28 and 11 of 12):

- **YouTube transcripts: done.** The caption download still comes back empty, so when it does, rattlecrawl now opens the page's own "Show transcript" panel in the browser and reads its rows. On the benchmark video that gives 24 timestamped lines from 0:01 to 3:23 (the video is 3:33); a second video gave its 3 lines. It adds about 5 s to a YouTube scrape. In this run Firecrawl's Markdown had no transcript. Verified live on two videos only; there is no offline test, because it depends on YouTube's page.
- **Best Buy: partly understood, not fixed.** Two things were found. From outside the US, Best Buy answers with a "select your country" page; rattlecrawl now asks with the site's own `intl=nosplash` parameter, which is what that page's "United States" link does. And the windowed browser did get the real product page, three times, before Best Buy began refusing this address again; through the proxy it got it once in four tries. A headless failure of this kind (a cut connection, not a bot-check page) is now retried in the full browser. So Best Buy depends on the address and the moment, and in the benchmark rerun both pages failed again. A suspicion that rattlecrawl's own request checking in the browser caused the refusals was tested and not confirmed.
- **A short memory per site:** within one process, for 15 minutes, a site whose bot check only the full browser passed goes straight to the full browser, and a site that left plain HTTP hanging gets a shorter plain attempt. A second LEGO page took 4.5 s after the first took 20 s.

**Blind check on 20 new hosts** (`crawler/bench/sbs/botcheck/`). The full-browser retry was chosen on the pages above, so it was tested on 20 hosts used nowhere else: well-known sites picked for being bot-protected, with the list committed before either run. Both runs were direct, with no proxy, one attempt each.

| | Fetched of 20 |
|---|---|
| Headless browser only | 6 |
| With the full-browser retry | 10 |

- **Cloudflare:** 7 hosts blocked the headless browser. The full browser passed the check on 5 (Canva, Udemy, Upwork, Medium and Indeed) and not on 2 (Crunchbase, Glassdoor). Indeed then returned a real 404: the address was a bad guess, as were Amazon's and Target's.
- **Other vendors:** Tripadvisor (DataDome) and Wayfair (PerimeterX) refused both.
- **Plain refusals stand:** Home Depot and eBay answered the plain request with HTTP 403 and Realtor.com with 429. None is a recognised bot check, so rattlecrawl did not retry them in a browser.
- **No comparison:** Firecrawl and Webclaw were not run on this set. It measures the retry, not the ranking.

Results: `crawler/bench/sbs/live/results-2026-12-19-mac-fallback.json`, `crawler/bench/sbs/fresh/live-2026-12-19-mac-fallback.json` and `crawler/bench/sbs/botcheck/results-2026-12-19.json`.

### From a data-centre address, full-browser retry on

Run on 2026-12-20, to answer the question left open above: does 23 of 28 hold on a server? **It does not. 19 of 28, the same as the first cloud baseline, and the full-browser retry gained no page.**

- **The machine:** a cloud sandbox, Linux x86-64, with its network allowlist off. Requests leave through the sandbox's HTTPS proxy from a Google Cloud address (AS396982). Xvfb (1366x1024x24) was started directly and `DISPLAY` set, so the full-browser retry was on. Playwright 1.63.0 with its Chromium (revision 1243).
- **No proxy was used:** `RATTLECRAWL_PROXY` was unset in every command. Default settings otherwise, 30 s timeout, 10 pages at a time.
- **Engine: the proved Rattle binary** (`opt/rattlecrawl_extract`, 0003b800; `rattlecrawl engine` reports `rattle` and its self-test agrees). Every extracted page reports `engine: rattle`.
- **No stealth,** as before.

| Set | First attempt | After one retry of each failure | Control: full browser off (`RATTLECRAWL_FULL_BROWSER=0`) | Home connection, defaults | Firecrawl | Webclaw |
|---|---|---|---|---|---|---|
| 28 pages | 19 | 19 | 19 | 23 | 26 | 22 |
| 12 fresh hosts | 10 | 10 | not run | 11 | 12 | not run |

- **The full-browser retry ran and changed nothing here.** The control fetched the same 19 pages. No result carries `unblockedBy: full-browser`, and none carries a warning that the step failed or was skipped. From the home connection the same step passed Cloudflare's check on LEGO, AP News and Britannica; from this address all three stayed blocked.
- **Checked one page at a time, outside the benchmark:** LEGO, AP News and Britannica were each loaded alone in the full browser with 20 s to settle. Each stayed on Cloudflare's "Just a moment..." page. The challenge script loaded from `challenges.cloudflare.com` (HTTP 200) and the challenge's own request was then answered 401. So the challenge ran and was refused; the sandbox did not block it, and running 10 pages at once was not the cause.
- **Fresh hosts:** 58 of 58 facts on the 10 pages fetched, with 8 boilerplate strings; 58 of 69 over all 12 (Firecrawl 65).

**The 9 failures of 28, the same on the first attempt, the retry and the control:**

| Page | Cause |
|---|---|
| LEGO, AP News | Cloudflare challenge, not passed in the headless or the full browser. Passed in the full browser from a home connection, so this is the address. |
| G2, Etsy | DataDome captcha, as everywhere. |
| YouTube | HTTP 429, Google's "unusual traffic" page, in both browsers. Fetched from a home connection, so this is the address. |
| Best Buy (2 pages) | No answer to a plain request (`curl` to `robots.txt` included). The browser's request timed out in the benchmark and ended in `net::ERR_HTTP2_PROTOCOL_ERROR` when loaded alone. As from the home connection. |
| Allrecipes | HTTP 402. The publisher refuses automated access; respected. |
| GitHub | HTTP 403 from the sandbox's own GitHub gate: the body is the sandbox's message about repository access, and GitHub never saw the request. **This result says nothing about rattlecrawl.** It stays in the count; without that gate the best case is 20 of 28. |

On the fresh hosts, Britannica and the Raspberry Pi forum served Cloudflare challenges that neither browser passed.

**Limits of this test:**

- **One address, one provider, one day.** Other data-centre ranges may be treated differently.
- **The browser's traffic went through the sandbox's forward proxy.** For lego.com and challenges.cloudflare.com the certificate seen was the site's public one, so TLS was not intercepted for those hosts. During the challenge the page asked for one other name, `brunhild.challenges.cloudflare.com`, which does not resolve in DNS; here that ended as a failed proxy tunnel (HTTP 502) instead of a DNS error. Whether Cloudflare's check reads anything from that difference is not known. It cannot be ruled out as a contributor to the three Cloudflare results.
- **The proxy-after-block step was not tested here.** That is the step expected to matter at a data-centre address, and the proxy was unset for this run by design.

**What this means:** the gain from 19 to 23 was measured on a home connection and does not carry to this data-centre address. The full-browser retry passes Cloudflare's check only where the address is already acceptable. On a server with no proxy, rattlecrawl is where the first baseline put it: 19 of 28, behind Webclaw (22) and Firecrawl (26).

Results: `crawler/bench/sbs/live/results-2026-12-20-datacentre.json` and `crawler/bench/sbs/fresh/live-2026-12-20-datacentre.json`.

## Extraction results

Facts found / facts checked, and boilerplate strings present.

**Live run, on the pages rattlecrawl fetched itself.** Firecrawl's and Webclaw's scores are from their own fetches of the same pages earlier in the day; news pages changed in between.

| Set | Firecrawl | rattlecrawl (live) | Webclaw |
|---|---|---|---|
| Held-out, the 9 pages rattlecrawl fetched | 51/54, noise 2 | 52/54, noise 3 | 45/48 on 8 of them, noise 3 |
| Development, the 9 pages rattlecrawl fetched and the checklist covers | 28/28, noise 3 | 28/28, noise 2 | 28/28, noise 3 |

The held-out rattlecrawl score includes the title fix, which was found on this set. Rattlecrawl's extra point over Firecrawl is the Allbirds fit note, which the live page included and Firecrawl's earlier fetch did not keep.

**Offline, on the HTML Firecrawl fetched:**

**Held-out set** (the fair comparison):

| Page | Firecrawl | rattlecrawl, as frozen | rattlecrawl, after the title fix | Webclaw (own fetch) |
|---|---|---|---|---|
| Best Buy product | 5/6 | 5/6 | 5/6 | failed |
| Costco product | 4/6 | 4/6 | 4/6 | failed |
| AP News article | 6/6 | 5/6 | 6/6 | 4/6 |
| Martin Fowler essay | 6/6 | 6/6 | 6/6 | 6/6 |
| MDN reference | 6/6 | 6/6 | 6/6 | 6/6 |
| Stack Overflow question | 6/6 | 5/6 | 6/6 | 5/6 |
| Allbirds product | 5/6 | 5/6 | 5/6 | 6/6 |
| docs.rs | 6/6 | 6/6 | 6/6 | 6/6 |
| Wikipedia (Marie Curie) | 6/6 | 6/6 | 6/6 | 6/6 |
| BBC Good Food recipe | 6/6, noise 2 | 6/6, noise 2 | 6/6, noise 2 | 4/6, noise 1 |
| Etsy listing | 5/5, noise 2 | 4/5, noise 2 | 4/5, noise 2 | failed |
| arXiv PDF | 6/6 | 6/6, noise 2 | 6/6, noise 2 | 6/6, noise 2 |
| **Total** | **67/71, noise 4** | **64/71, noise 6** | **66/71, noise 6** | **49/54 on 9 pages, noise 3** |
| Same 9 pages | 53/54, noise 2 | 51/54, noise 4 | 53/54, noise 4 | 49/54, noise 3; 51/54 with its title |

Webclaw returns the page title in a separate field rather than in its Markdown. Counting that title as the first line raises it from 49 to 51 of 54 (the AP News and Stack Overflow headlines), the same fault rattlecrawl's fix addresses.

- **What rattlecrawl missed, as frozen:**
  - The Stack Overflow question title and the AP News headline. Both sit outside the container that main-content extraction keeps. This is a general fault, so I fixed it: when the Markdown does not open with a heading and lacks an `<h1>` that the page's `<title>` or `og:title` repeats (scripts and comments ignored), that heading is added at the top. A first version took the first `<h1>` on the page; on Stack Overflow that was a sign-up dialog's, so the title must now match. The fix was found on the held-out set, so the "after" column is no longer held-out for those two pages. Nothing in the development set changed.
  - Review counts on Best Buy and Etsy, as written. Best Buy's "32,784 reviews" is in an element marked `aria-hidden`, which both rattlecrawl and Firecrawl drop; Etsy's "1,043 reviews" is in a screen-reader-only span, which rattlecrawl drops and Firecrawl keeps. Rattlecrawl does report both counts in its product section ("Rating: 4.8 from 32784 reviews"), without the comma, so the checklist does not match them.
- **Rattlecrawl's extra noise:** the arXiv PDF's page-1 permission notice and the arXiv identifier in the margin. Firecrawl's PDF parser drops both; Webclaw keeps both.
- **Both missed:** Costco's "390 Reviews" and a review headline, which appear in the HTML only inside `title` and `aria-label` attributes, not as visible text; and an Allbirds fit note in the size picker, which both tools' main-content extraction drops. Webclaw's Allbirds page (fetched separately, priced in euros) kept it.

**Development set** (tuned, for completeness): Firecrawl 47/47 with 5 noise strings, rattlecrawl 47/47 with 2, Webclaw 35/36 with 4 on the 11 pages it fetched. Rattlecrawl's lead here is in noise only (Best Buy carousel prices that Firecrawl keeps), on pages its code was built against.

**Fresh held-out set** (added later; `crawler/bench/sbs/fresh/`): 12 pages on 12 hosts never used before (three shops, the Guardian, the BBC, Django and PostgreSQL docs, a Joel on Software essay, a King Arthur recipe, a Raspberry Pi forum thread, GOV.UK and Britannica). A separate agent chose them and wrote the checklist from raw HTML only; it was committed before any tool's Markdown existed. Rattlecrawl ran on that raw HTML with binary 905adc07; Firecrawl's Markdown came from its own fetch about 15 minutes later. **Rattlecrawl 66 of 69 facts with 12 boilerplate strings; Firecrawl 65 of 69 with 11.** Both missed the same three (a byline on the Guardian, two ingredient lines on the recipe). On the recipe, rattlecrawl lost the whole ingredient list, not only the two checked lines, because the site puts it in an `<aside>` and rattlecrawl then dropped every aside. Firecrawl's Markdown has none of the ingredient lines either; why is undetermined; Firecrawl also missed No Starch's "Print Book and FREE Ebook, $59.99". Rattlecrawl kept one more related-product name (Fellow) and one more Britannica promo. This is level, not a win. Webclaw was not run on this set: its MCP tool returns page text only inline, which made 12 long pages too costly here.

**Fixed after scoring (post-hoc; the headline above stays 66 of 69):** an `<aside>` inside the main content is now kept unless more than half its text is link text or its class or id names boilerplate. Asides outside the main content are still dropped.
- **Effect with the new binary:**
  - Fresh set: 69 of 69 facts, with 13 boilerplate strings against 12. It now keeps the Guardian byline and the whole King Arthur ingredient list, and adds the Guardian's newsletter box.
  - Held-out set: 67 of 71, up from 66; Shopify's "fits true-to-size" note is in an aside.
  - Dev set: unchanged.
- **Validation on 10 more unused pages** chosen for having asides (`crawler/bench/sbs/aside-val/`): 51 to 63 of 70 facts, with boilerplate going from 8 to 13. The link-density part of the rule was designed after looking at those pages, so that set is not blind and isn't counted anywhere else; its README gives the blind result of the first version too (63 facts, 20 boilerplate).

**A finding against rattlecrawl that the checklist does not catch:** on Wikipedia it kept the article's maintenance banners ("This article has multiple issues"), which Firecrawl drops. **Fixed since:** MediaWiki's `ambox` class is now boilerplate in both the Rattle converter and the TypeScript one (re-proved from a clean build, binary 905adc07; differential test 0 mismatches); live, the banners are gone from the Web scraping article and nothing else changed. On LEGO it leaves out membership and shipping text that Firecrawl keeps.

## Brand results

Rattlecrawl's brand tool now reads the page as a browser draws it, when a browser is installed: the background of visible buttons (weighted by size), else the header's background, else the page's declared `theme-color`, else button rules and variables in the stylesheets, else the link colour. The logo is the first visible image or SVG in a link to the home page or one marked as the logo. A page that is a bot check is reported as an error, not branded "Just a moment...". The API and MCP brand tools now go through the same fetcher as scrape, with its block detection and browser fallback.

**Held-out set 1** (6 sites, frozen before the logo change, scored before the fixes above; `crawler/bench/sbs/live/brand-heldout.json`): rattlecrawl matched Firecrawl's logo on 4 of 6 and its primary colour on 2 of 6. Stack Overflow came back as the Cloudflare page; Wikipedia came back as its publisher (the Wikimedia Foundation). Firecrawl was clearly better.

**Held-out set 2** (5 sites, frozen before the computed-style change; `brand-heldout2.json`): neither tool clearly ahead. The logo agreed on Hacker News; Firecrawl gave no logo for Paul Graham and docs.rs where rattlecrawl fell back to the favicon. Rattlecrawl missed Hacker News's orange (fixed afterwards, see below); Paul Graham and docs.rs differ with no clear right answer; NPR's text site has no colours; Firecrawl refused Reddit, and rattlecrawl returned Reddit's wordmark and #d93900.

**All 16 sites after the fixes** (now all development, so tuned), scored by the rule frozen with set 1 (logo: the same file or SVG; primary: within about 10 per channel of Firecrawl's, or the site's documented brand colour):

- **Logo:** the same as Firecrawl's on 11 of the 12 sites where Firecrawl found one. Stack Overflow is the exception: rattlecrawl returns the PNG logo from the page's structured data, Firecrawl the SVG wordmark in the header.
- **Primary colour:** agrees with Firecrawl on 7 of 14 (Allbirds, Good Food, Stripe, Stack Overflow, Python, Wikipedia, Hacker News) and differs on 7 (React, MDN, arXiv, Costco, martinfowler.com, Paul Graham, docs.rs). On 4 of those 7 (React, arXiv, martinfowler.com, docs.rs) rattlecrawl's colour is the one Firecrawl lists as secondary or accent. NPR's text site has no colours and Firecrawl refused Reddit, so those two are not counted.
- **Why some differ:** MDN and React have no coloured buttons; Firecrawl appears to use the logo's or link colour there, and rattlecrawl falls back to stylesheet rules. On Costco the page's own scripts failed in this sandbox's browser (a script chunk from costco.com was aborted; cause not determined), so the colours came from the stylesheets; in one earlier run the page rendered and rattlecrawl matched Firecrawl's #005DAB.
- **These are single samples.** When all sites ran 10 at a time, two sites (Good Food, arXiv) gave different colours than when run 2 or 4 at a time; the numbers above are from runs of 4.

## The user's list of gaps

The list came from the user's own testing of another tool. Each item is marked **done** (checked on a real page's HTML), **tested against a mock** (a local server stands in for the real service), or **not verified**.

| Gap | rattlecrawl now | Evidence |
|---|---|---|
| G2 failed with a bot challenge | **Not fixed.** Live, rattlecrawl hit the same wall: a DataDome interactive captcha (served through Cloudflare's CDN), which its browser retry did not pass, twice. It reports the block clearly (`blocked: datadome`) instead of returning the challenge page; rattlecrawl does not solve captchas. On Firecrawl's G2 HTML it extracts the rating, 4.7 from 2,164 reviews. | live run |
| YouTube returned no captions | **Done since (see "Three later additions"): the transcript is read from the page's own transcript panel.** Earlier: **Not verified live:** YouTube redirected rattlecrawl to Google's "unusual traffic" page (HTTP 429), twice, so the video page itself never loaded. Offline, on the real page's HTML, it finds 6 caption tracks, the length and the view count. Choosing a track and turning YouTube's caption format into text are unit-tested. **Downloading the captions was never exercised.** In this run Firecrawl's Markdown had no transcript either. | `sites.test.ts`, live run |
| Best Buy ratings came back as 0 | **done** for page data: a product with no reviews gets no rating (Best Buy, development set) and the held-out Best Buy page gets 4.8 from 32,784. **Tested against a mock** for LLM extraction: schema fields can be null, and the prompt says to use null rather than 0. | `sites.test.ts`, `unit.test.ts` |
| Brand tool gave no colours or logo for stripe.com | **Done for Stripe; level with Firecrawl on logos elsewhere, slightly behind on colours.** Live on stripe.com: name "Stripe", the inline Stripe SVG logo, and primary colour #533afd, the same as Firecrawl's (tuned: found after reading Stripe's stylesheets). Across 16 sites, see Brand results below. Webclaw returned no colours and no logo for Stripe. | `sites.test.ts`, `integration.test.ts`, live run |
| Research left out the plan price | **not verified**: research needs an Anthropic key, which this environment does not have. | none |
| Costco search page empty; same-day pages redirect to login | **Not verified.** Live, rattlecrawl fetched a Costco category page and a Costco product page without a browser and without being blocked, but the category page has no products in its HTML, for every tool. Automatic rendering did not trigger, because the page has enough text without the products. Forced rendering in this sandbox gave Costco's own "This page couldn't load" screen with HTTP 200 (one of the page's scripts from costco.com was aborted; cause not determined); rattlecrawl now warns when a rendered page is a framework error screen instead of returning it silently. Search results and same-day pages were not in the test set. | live run |
| LEGO gallery images came back as page links | **done**: 39 image files from LEGO's product page. | development set |
| No image search | **tested against a mock** (Brave and SearXNG image APIs). | `llm.test.ts` |
| MCP doesn't show credits used per call | **done**: each tool result ends with "Credits: N used by this call, M left this month", plus the same in `_meta`. A failed scrape is refunded. Checked in the Docker image too. | `accounts.test.ts` |
| Reddit threads with comments | **Done live, by a different route than planned:** Reddit's JSON endpoint refused this address, so rattlecrawl rendered the thread in a browser and returned the post and its 4 visible comments, as Webclaw did. Firecrawl refused Reddit. The JSON route is tested only against a mock. | live run, `sites.test.ts` |
| 10 requests at once, per-URL batch errors, flat one credit per page | **Done live:** 28 pages, 10 at a time; every failure was a per-page error naming its cause, and none came from concurrency. A scrape costs one credit whatever the page, a 15-page PDF included; each LLM call (JSON extraction, summary) costs 5 more. | `integration.test.ts` |

## What would change the result

1. **Bot protection is the gap.** Rattlecrawl lost 6 of 28 pages to Cloudflare, DataDome, YouTube's rate limit and Best Buy. Two of those (LEGO, AP News) need `challenges.cloudflare.com` allowed in this sandbox before they say anything about rattlecrawl. G2 and Etsy are interactive DataDome captchas, which rattlecrawl will not solve. Running it through a residential proxy (`RATTLECRAWL_PROXY`) is the cheapest test of whether the rest closes; solving challenges is a larger project and an arms race. **That test has now run (see "Rerun through a proxy"): the proxy did not close the gap.** With it, on a different machine, YouTube was fetched and nothing else changed for the better: both Cloudflare challenges, both DataDome captchas and both Best Buy pages still failed, with `challenges.cloudflare.com` reachable through the proxy. The proxy provider also refused two hosts outright (stripe.com, www.gov.uk). A likely reason for the rest, not tested then, is that these checks recognise an automated browser whatever address it comes from; rattlecrawl does not hide that. **Tested since:** Cloudflare's check on three of four sites refuses the headless build and accepts full Chromium with a window, unmodified. With that retry rattlecrawl fetched 23 of 28. DataDome refuses every build.
2. **Best Buy:** plain HTTP now gets half the time budget when a browser is installed, and a timeout is retried in the browser with the rest (tested against a local server that never answers non-browser clients). Live, Best Buy's page through the browser ended in a 502 from this sandbox's proxy after 32 s, so the change is not verified on Best Buy.
3. A fresh held-out set, on hosts not yet used, so the title and brand fixes are measured on pages they were not found on.
