"""Word-level agreement between two Markdown files: precision and recall of `ours` against `reference`.

Markdown syntax, link targets and image tags are removed first, so this compares the text that a reader sees.
Usage: python3 -I agreement.py OURS REFERENCE
"""
import re
import sys
from collections import Counter


def words(path):
    text = open(path, encoding="utf-8", errors="replace").read()
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", text)
    text = re.sub(r"\]\([^)]*\)", "] ", text)
    text = re.sub(r"https?://\S+", " ", text)
    return Counter(w.lower() for w in re.findall(r"\w+", text))


def agreement(ours, ref):
    a, b = words(ours), words(ref)
    common = sum((a & b).values())
    p = common / max(1, sum(a.values()))
    r = common / max(1, sum(b.values()))
    f = 2 * p * r / max(1e-9, p + r)
    return p, r, f


if __name__ == "__main__":
    p, r, f = agreement(sys.argv[1], sys.argv[2])
    print(f"precision={p:.3f} recall={r:.3f} f1={f:.3f}")
