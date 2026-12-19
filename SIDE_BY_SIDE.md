# Side-by-side: rattlecrawl, Firecrawl and Webclaw

Measured on 2026-12-19 in this container. Short version:

- **Fetching:** rattlecrawl fetched **no** pages. This environment's network proxy refuses public websites, and allowing them needs a change only the user can approve. Every rattlecrawl number below comes from running it offline on HTML that Firecrawl fetched. So nothing here says whether rattlecrawl gets past bot checks, logins or rate limits.
- **Extraction from the same HTML:** on a held-out set whose checklist was written by someone who never saw any tool's output, **rattlecrawl scored 64 of 71 facts and Firecrawl 67**, with 6 boilerplate strings against Firecrawl's 4. After one general fix, found on that set and described below, rattlecrawl scored 66. On the 9 pages Webclaw fetched, rattlecrawl and Webclaw tie at 51 of 54 once Webclaw's separately returned title is counted (49 without it).
- **The claim "beats both" is not supported.** Rattlecrawl is slightly behind Firecrawl on extraction, level with Webclaw, behind Firecrawl on brand colours, and untested on fetching, which is where most of the failures in this test happened.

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
| Development (15) | 14: Reddit refused ("URL is blocked by Firecrawl policy") | 12: Best Buy HTTP 500 (twice), G2 bot challenge (HTTP 502), YouTube HTTP 502 | not attempted |
| Held-out (13) | 12: Allrecipes refused (same policy error) | 10: Best Buy HTTP 500 (twice), Costco timed out (twice), Etsy bot challenge | not attempted |
| Total (28) | 26 | 22 | not attempted |

Webclaw fetched both pages Firecrawl refused (Reddit, with comments, and Allrecipes).

## Extraction results

Facts found / facts checked, and boilerplate strings present.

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
| G2 failed with a bot challenge | **not verified**: rattlecrawl detects bot-check pages and retries them in a real browser, optionally through a proxy you supply; it does not solve CAPTCHAs. It fetched nothing live. On Firecrawl's G2 HTML it extracts the rating, 4.7 from 2,164 reviews. | blocked on network access |
| YouTube returned no captions | **done** for finding the tracks: on the real page's HTML it finds 6 caption tracks, the length and the view count. Choosing a track and turning YouTube's caption format into text are unit-tested. **Downloading the captions was never exercised**, not even against a mock. In this run Firecrawl's Markdown had no transcript either. | `sites.test.ts` |
| Best Buy ratings came back as 0 | **done** for page data: a product with no reviews gets no rating (Best Buy, development set) and the held-out Best Buy page gets 4.8 from 32,784. **Tested against a mock** for LLM extraction: schema fields can be null, and the prompt says to use null rather than 0. | `sites.test.ts`, `unit.test.ts` |
| Brand tool gave no colours or logo for stripe.com | **Partly done.** On Stripe's HTML: name "Stripe", logo = the inline Stripe SVG, a colour list and fonts. Rattlecrawl now also reports a primary colour when button rules, a CSS variable named primary, brand or accent, or `theme-color` give one; on Stripe's HTML alone none does, so it reports none. (A first version guessed #ffe0d1 from an illustration's inline style; it no longer uses inline styles for this.) Firecrawl reports #533AFD. Where Firecrawl gets that from, and whether rattlecrawl would find it in Stripe's stylesheets, was not checked. **Firecrawl's branding output is better.** Webclaw returned no colours and no logo. | `sites.test.ts` |
| Research left out the plan price | **not verified**: research needs an Anthropic key, which this environment does not have. | none |
| Costco search page empty; same-day pages redirect to login | **not verified**: rattlecrawl renders JavaScript pages in a browser, but fetched nothing live. Costco's category page has no products in its raw HTML, for every tool. | blocked on network access |
| LEGO gallery images came back as page links | **done**: 39 image files from LEGO's product page. | development set |
| No image search | **tested against a mock** (Brave and SearXNG image APIs). | `llm.test.ts` |
| MCP doesn't show credits used per call | **done**: each tool result ends with "Credits: N used by this call, M left this month", plus the same in `_meta`. A failed scrape is refunded. Checked in the Docker image too. | `accounts.test.ts` |
| Reddit threads with comments | **tested against a mock**: rattlecrawl reads Reddit's JSON endpoint and writes the post with nested comments. Firecrawl refused Reddit; Webclaw fetched it. | `sites.test.ts` |
| 10 requests at once, per-URL batch errors, flat one credit per page | Batch errors per URL: tested on localhost. Concurrency against real sites: **not verified**. A scrape costs one credit whatever the page, a 15-page PDF included; each LLM call (JSON extraction, summary) costs 5 more. | `integration.test.ts` |

## What would settle "beats both"

1. Allow rattlecrawl to fetch public websites (an environment network change the user approves), and rerun both sets through rattlecrawl's own fetcher. Fetch failures decided more of this comparison than extraction did.
2. A fresh held-out set, so the title fix is measured on pages it was not found on.
3. Brand colours checked live on a few sites against Firecrawl's `branding`.
