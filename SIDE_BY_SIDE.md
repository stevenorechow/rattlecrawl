# Side-by-side: rattlecrawl, Firecrawl and Webclaw

Measured on 2026-12-19 in this container. Short version:

- **Fetching (live run, added after the sites were allowed):** rattlecrawl fetched **19 of 28** pages through its own fetcher, against Firecrawl's 26 and Webclaw's 22. It lost on bot protection: Cloudflare (LEGO, G2, AP News), DataDome (Etsy), YouTube's rate limit, and two Best Buy timeouts. One more failure, GitHub, was this sandbox's proxy, not GitHub. Rattlecrawl ran from a cloud data-centre address with no proxy, which is how a self-hosted install runs by default; Firecrawl and Webclaw run on their own infrastructure.
- **Extraction from the same HTML:** on a held-out set whose checklist was written by someone who never saw any tool's output, **rattlecrawl scored 64 of 71 facts and Firecrawl 67**, with 6 boilerplate strings against Firecrawl's 4. After one general fix, found on that set and described below, rattlecrawl scored 66. On the 9 pages Webclaw fetched, rattlecrawl and Webclaw tie at 51 of 54 once Webclaw's separately returned title is counted (49 without it).
- **Extraction on the pages rattlecrawl fetched itself:** 52 of 54 facts on the 9 held-out pages, against Firecrawl's 51 on the same pages.
- **The claim "beats both" is not supported.** Rattlecrawl fetches the fewest pages of the three, is level with Firecrawl and Webclaw on extraction, and is behind Firecrawl on brand logos and colours.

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
| Development (15) | 14: Reddit refused ("URL is blocked by Firecrawl policy") | 12: Best Buy HTTP 500 (twice), G2 bot challenge (HTTP 502), YouTube HTTP 502 | 10: Cloudflare challenge on LEGO and G2; YouTube redirected to Google's "unusual traffic" page (HTTP 429); Best Buy timed out at 60 s; GitHub refused by this sandbox's proxy |
| Held-out (13) | 12: Allrecipes refused (same policy error) | 10: Best Buy HTTP 500 (twice), Costco timed out (twice), Etsy bot challenge | 9: Cloudflare challenge on AP News; DataDome on Etsy; Allrecipes HTTP 402 (the publisher refuses this address); Best Buy timed out at 60 s |
| Total (28) | 26 | 22 | 19 (20 of 28 would be the best case, if GitHub, blocked here by the sandbox, had worked) |

- Webclaw fetched both pages Firecrawl refused (Reddit, with comments, and Allrecipes).
- Rattlecrawl fetched Reddit, which Firecrawl refused, and the Costco product, on which Webclaw timed out. Reddit's JSON endpoint refused this address (HTTP 403), so rattlecrawl fell back to rendering the page in a browser, which passed Reddit's JavaScript check and returned the post and its 4 visible comments. Webclaw returned the same post and 4 comments.
- **Rattlecrawl's run:** all 28 pages, 10 at a time, with one retry for each failure, as for the other two (`crawler/bench/sbs/live/`, results in `results-2026-12-19.json`). Each failure came back as a clear per-page error with the blocking vendor named; none was caused by running 10 at once. Pages that needed no browser took 0.2–2.1 s; pages rendered in a browser took 11–23 s. Retries failed the same way.
- Rattlecrawl detects these blocks and retries in a browser, but it does not solve challenges and had no proxy configured. With a residential proxy (`RATTLECRAWL_PROXY`) the result could differ; that was not tested.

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

**A finding against rattlecrawl that the checklist does not catch:** on Wikipedia it keeps the article's maintenance banners ("This article has multiple issues"), which Firecrawl drops. On LEGO it leaves out membership and shipping text that Firecrawl keeps.

## The user's list of gaps

The list came from the user's own testing of another tool. Each item is marked **done** (checked on a real page's HTML), **tested against a mock** (a local server stands in for the real service), or **not verified**.

| Gap | rattlecrawl now | Evidence |
|---|---|---|
| G2 failed with a bot challenge | **Not fixed.** Live, rattlecrawl hit the same wall: a Cloudflare challenge, which its browser retry did not pass, twice. It reports the block clearly (`blocked: cloudflare`) instead of returning the challenge page. On Firecrawl's G2 HTML it extracts the rating, 4.7 from 2,164 reviews. | live run |
| YouTube returned no captions | **Not verified live:** YouTube redirected rattlecrawl to Google's "unusual traffic" page (HTTP 429), twice, so the video page itself never loaded. Offline, on the real page's HTML, it finds 6 caption tracks, the length and the view count. Choosing a track and turning YouTube's caption format into text are unit-tested. **Downloading the captions was never exercised.** In this run Firecrawl's Markdown had no transcript either. | `sites.test.ts`, live run |
| Best Buy ratings came back as 0 | **done** for page data: a product with no reviews gets no rating (Best Buy, development set) and the held-out Best Buy page gets 4.8 from 32,784. **Tested against a mock** for LLM extraction: schema fields can be null, and the prompt says to use null rather than 0. | `sites.test.ts`, `unit.test.ts` |
| Brand tool gave no colours or logo for stripe.com | **Done for Stripe, partly elsewhere.** Live on stripe.com: name "Stripe", logo = the inline Stripe SVG, colours, fonts, and primary colour #533afd, the same as Firecrawl's. That primary colour comes from Stripe's button rule once its CSS variables are resolved, a change I made after seeing Stripe's stylesheets, so Stripe is tuned. On four sites it was not tuned on, rattlecrawl's primary colour matched Firecrawl's on Allbirds (#1990c6) and BBC Good Food (#528336) and differed on React (#404756, Firecrawl's secondary; Firecrawl says #087EA4) and MDN. On all four, rattlecrawl's logo was a favicon or touch icon while Firecrawl found the real logo. **Firecrawl's branding is still better.** Webclaw returned no colours and no logo for Stripe. | `sites.test.ts`, live run |
| Research left out the plan price | **not verified**: research needs an Anthropic key, which this environment does not have. | none |
| Costco search page empty; same-day pages redirect to login | **Not verified.** Live, rattlecrawl fetched a Costco category page and a Costco product page without a browser and without being blocked, but the category page has no products in its HTML, for every tool, and its automatic browser rendering did not trigger on it. Search results and same-day pages were not in the test set. | live run |
| LEGO gallery images came back as page links | **done**: 39 image files from LEGO's product page. | development set |
| No image search | **tested against a mock** (Brave and SearXNG image APIs). | `llm.test.ts` |
| MCP doesn't show credits used per call | **done**: each tool result ends with "Credits: N used by this call, M left this month", plus the same in `_meta`. A failed scrape is refunded. Checked in the Docker image too. | `accounts.test.ts` |
| Reddit threads with comments | **Done live, by a different route than planned:** Reddit's JSON endpoint refused this address, so rattlecrawl rendered the thread in a browser and returned the post and its 4 visible comments, as Webclaw did. Firecrawl refused Reddit. The JSON route is tested only against a mock. | live run, `sites.test.ts` |
| 10 requests at once, per-URL batch errors, flat one credit per page | **Done live:** 28 pages, 10 at a time; every failure was a per-page error naming its cause, and none came from concurrency. A scrape costs one credit whatever the page, a 15-page PDF included; each LLM call (JSON extraction, summary) costs 5 more. | `integration.test.ts` |

## What would change the result

1. **Bot protection is the gap.** Rattlecrawl lost 6 of 28 pages to Cloudflare, DataDome, YouTube's rate limit and Best Buy. Running it through a residential proxy (`RATTLECRAWL_PROXY`) is the cheapest test of whether that closes the gap; solving challenges is a larger project and an arms race.
2. A fresh held-out set, so the title fix is measured on pages it was not found on.
3. Brand logos: find the site's logo (an `<svg>` or `<img>` in the link to the home page) rather than falling back to the favicon.
