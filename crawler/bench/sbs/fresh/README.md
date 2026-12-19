# Fresh held-out pages (checks3.json)

- The 12 pages in urls.json were chosen by a Claude subagent on 2026-12-19, avoiding every host used in earlier benchmark sets.
- checks3.json was written from each page's raw HTML only (Firecrawl rawHtml, maxAge 0), without seeing any tool's Markdown output; every "must" string is verbatim visible text and passes check_sources(), and no must or noise string sits only inside aria-hidden or visually-hidden elements.
- Swaps: none were needed. shop2 was requested as nostarch.com/rust-programming-language-2nd-edition, which redirects to the 3rd-edition page; urls.json holds the final URL.
- news2 (BBC): the visible headline differs from the page's <title>; the check uses the visible headline.
