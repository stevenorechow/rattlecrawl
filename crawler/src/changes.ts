// Change tracking: remembers the Markdown of each URL (per tag) on disk and
// reports whether it is new, the same or changed since the last scrape, with
// a line diff.

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface ChangeResult {
  changeStatus: "new" | "same" | "changed";
  previousScrapeAt: string | null;
  diff?: string;
}

const DIR = process.env.RATTLECRAWL_STATE_DIR ?? join(homedir(), ".rattlecrawl", "changes");

function key(url: string, tag: string): string {
  return createHash("sha256").update(tag + "\0" + url).digest("hex").slice(0, 32);
}

// Longest-common-subsequence line diff; inputs are capped so it stays cheap.
export function lineDiff(a: string, b: string, maxLines = 2000): string {
  const x = a.split("\n").slice(0, maxLines);
  const y = b.split("\n").slice(0, maxLines);
  const n = x.length, m = y.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: string[] = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) {
      i++;
      j++;
    } else if (j < m && (i === n || dp[i][j + 1] >= dp[i + 1][j])) out.push("+ " + y[j++]);
    else out.push("- " + x[i++]);
  }
  return out.join("\n");
}

export async function trackChange(url: string, markdown: string, tag = "default"): Promise<ChangeResult> {
  await mkdir(DIR, { recursive: true });
  const file = join(DIR, key(url, tag) + ".json");
  let prev: { markdown: string; at: string } | null = null;
  try {
    prev = JSON.parse(await readFile(file, "utf8"));
  } catch {}
  await writeFile(file, JSON.stringify({ url, markdown, at: new Date().toISOString() }));
  if (!prev) return { changeStatus: "new", previousScrapeAt: null };
  if (prev.markdown === markdown) return { changeStatus: "same", previousScrapeAt: prev.at };
  return { changeStatus: "changed", previousScrapeAt: prev.at, diff: lineDiff(prev.markdown, markdown) };
}
