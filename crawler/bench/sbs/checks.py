"""Tool-neutral checklist for the side-by-side benchmark.

Each page has facts a reader needs (must) and boilerplate that should not be in
the main-content Markdown (noise). Facts were taken from the page's raw HTML;
check_sources() confirms every "must" string occurs in it, so no check asks for
something the page did not contain.

    python3 -I checks.py SBS_DIR                 # scores fc.md, wc.md, rc.md per page
    python3 -I checks.py SBS_DIR checks.json     # the same, with checks read from a file
"""
import html as htmlmod
import json
import os
import re
import sys

CHECKS = {
    "wiki": {
        "must": ["data scraping used for extracting data from websites", "Techniques", "Legal issues", "Methods to prevent web scraping"],
        "noise": ["Jump to content", "Main menu", "Privacy policy", "Toggle the table of contents"],
    },
    "pg": {
        "must": ["How to Do Great Work", "July 2023", "The first step is to decide what to work on", "Notes"],
        "noise": [],
    },
    "pydocs": {
        "must": ["9.2. Python Scopes and Namespaces", "9.10. Generator Expressions", "def scope_test():", "class Reverse:"],
        "noise": ["Previous topic", "Report a bug", "Show source", "Theme"],
    },
    "react": {
        "must": ["Creating and nesting components", "function MyButton()", "Sharing data between components", "Next Steps"],
        "noise": ["Copyright", "On this page", "Is this page useful?"],
    },
    "npr": {
        # Webclaw fetched later than Firecrawl and the list had changed, so only
        # stories present in both fetches are checked.
        "must": ["Former employees say OpenAI and Anthropic prioritized winning over safety", "Saturday, December 19, 2026"],
        "noise": ["Terms of Use", "Privacy Policy", "Contact Us"],
    },
    "hn": {
        "must": ["The Wastefulness of Tech", "GPT‑Live‑1.2 with full-duplex video", "points by", "comments"],
        "noise": [],
    },
    "github": {
        "must": ["Playwright is a framework for web automation and testing", "npm init playwright@latest", "Cross-Browser Support"],
        "noise": ["Skip to content", "Footer navigation", "© 2026 GitHub"],
    },
    "bestbuy": {
        "must": ["Shure", "Lightweight Sound-Isolating Ear Bud Headphones", "7705192", "E4C-N-EFS"],
        # Recommendation carousels for other products, not this product.
        "noise": ["$849.00", "$519.99"],
        # The product has no reviews; a rating of 0 would be invented.
        "forbid_regex": [r"(?i)rating[^\n]{0,20}\b0(\.0)?\b"],
    },
    "lego": {
        "must": ["Rayquaza", "$129.99", "72168", "1083|1,083"],
        "noise": [],
        # Gallery images should be image files, not links back to the page.
        "min_count": {r"https://www\.lego\.com/cdn/cs/set/assets/[^)\s]*72168[^)\s]*\.(png|jpg|jpeg|webp)": 10},
        "forbid_regex": [r"!\[[^\]]*\]\(https://www\.lego\.com/en-us/product/rayquaza-72168\)"],
    },
    "g2": {
        "must": ["Firecrawl", "4.7", "2164|2,164", "Fast, Reliable JS Rendering with Geo-Targeting"],
        "noise": [],
    },
    "youtube": {
        "must": ["Never Gonna Give You Up", "Rick Astley", "The official video for"],
        "noise": [],
    },
    "stripe": {
        "must": ["Financial infrastructure to grow your revenue"],
        "noise": [],
    },
    "arxiv": {
        "must": ["Attention Is All You Need", "Ashish Vaswani", "The dominant sequence transduction models", "Submitted on 12 Jun 2017"],
        "noise": ["arXivLabs: experimental projects", "Bibliographic Explorer Toggle", "Disable MathJax"],
    },
    "costco": {
        "must": ["Gaming Laptops"],
        "noise": [],
    },
}


def page_text(raw):
    raw = re.sub(r"<(script|style)\b.*?</\1\s*>", " ", raw, flags=re.S | re.I)
    spaced = re.sub(r"\s+", " ", htmlmod.unescape(re.sub(r"<[^>]+>", " ", raw)))
    joined = re.sub(r"\s+", " ", htmlmod.unescape(re.sub(r"<[^>]+>", "", raw)))
    return spaced + " " + joined


def plain(md):
    """Markdown as text: link and emphasis syntax removed, spaces collapsed."""
    md = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", md)
    md = re.sub(r"(\*\*|__|`)", "", md)
    return re.sub(r"\s+", " ", md)


def has(text, alt):
    return any(a in text for a in alt.split("|"))


def check_sources(d):
    bad = []
    for tag, c in CHECKS.items():
        p = os.path.join(d, tag, "raw.html")
        if not os.path.exists(p):
            continue
        raw = open(p, encoding="utf-8").read()
        t = page_text(raw) + raw
        bad += [f"{tag}: {m}" for m in c["must"] if not has(t, m)]
    return bad


def score(md, c):
    text = plain(md) + " " + md
    got = sum(has(text, m) for m in c["must"])
    total = len(c["must"])
    for pat, n in c.get("min_count", {}).items():
        total += 1
        got += len(set(m.group(0) for m in re.finditer(pat, md))) >= n
    noise = [n for n in c["noise"] if n in text]
    noise += [r for r in c.get("forbid_regex", []) if re.search(r, md)]
    return got, total, noise


def main(d):
    bad = check_sources(d)
    if bad:
        print("checks not supported by the raw HTML:", bad)
    rows = {}
    for tag, c in CHECKS.items():
        row = {}
        for tool, path in (("firecrawl", "fc.md"), ("webclaw", "wc.md"), ("rattlecrawl", "rc.md")):
            p = os.path.join(d, tag, path)
            if not os.path.exists(p):
                row[tool] = None
                continue
            got, total, noise = score(open(p, encoding="utf-8").read(), c)
            row[tool] = {"must": f"{got}/{total}", "noise": noise}
        rows[tag] = row
    print(json.dumps(rows, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    if len(sys.argv) > 2:
        with open(sys.argv[2], encoding="utf-8") as f:
            CHECKS = json.load(f)
    main(sys.argv[1])
