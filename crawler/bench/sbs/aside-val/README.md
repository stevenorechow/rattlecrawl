# Aside validation pages (checks.json)

These pages test one change: how the extractor treats `<aside>` inside a page's main content. Before the change it dropped every aside. That lost the King Arthur recipe's whole ingredient list on the fresh set.

**How the pages were chosen.** A Claude subagent picked them on 2026-12-19, as follows:
- 10 pages on 10 hosts used in no earlier set: 3 recipes, 3 news articles, 2 docs pages and 2 product pages.
- Each page has at least one `<aside>` inside `<main>` or `<article>`.
- The raw HTML came from Firecrawl's rawHtml with maxAge 0.

**How the checklist was written.**
- The agent wrote it from raw HTML only and never saw any tool's Markdown.
- It was asked to put musts and noise strings inside asides where the page had such material.
- Every string is verbatim visible text inside one element.
- The raw HTML stays out of git.

**Not a benchmark.** The set was selected for this change, so it overstates what the change does on ordinary pages. Its numbers are not counted in any headline or denominator. No Firecrawl or Webclaw output was fetched for these pages, so they support no comparison between tools.

**Results** (`scores-2026-12-19.json`, rattlecrawl only, 70 facts):

| Extractor | Facts | Noise strings | Note |
|---|---|---|---|
| 905adc07 (every aside dropped) | 51 | 8 | |
| v1: an aside inside the main content is kept unless its class or id names boilerplate | 63 | 20 | blind: decided before this set existed |
| v2, shipped: v1, plus an aside whose text is more than half link text is dropped | 63 | 13 | designed after seeing per-aside link density on this set; not blind |

**What the 12 extra facts are.** They are the 12 musts the agent placed inside asides on news1, news2, doc1 and doc2:
- bylines and author roles;
- pull quotes;
- documentation tips and cautions;
- key-point and note boxes.

**The 5 noise strings v2 still adds.**
- A memorial box on a recipe blog (2 strings).
- A course advert in an Astro docs page (2 strings).
- One "View all partners" line in The Conversation's article-information panel.

None of these is mostly links, and their classes don't name boilerplate.

**Misses not caused by asides** (unchanged by this change):
- **prod1 (B&H, 3/7).** The page has a single `<article>`, which holds only the overview text, and the extractor prefers it over the page-wide `<main>`. The price, the spec table and the in-the-box aside are outside that article.
- **news3 (Independent, 5/7).** The byline and date are in a `<footer>` element inside the article header, and `<footer>` is always dropped in main-content mode.
- **news1 (CNN, 6/7).** The byline is in the page's headline section, outside `<article>` and `<main>`. The headline itself is restored from the page title.
