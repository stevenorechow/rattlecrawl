// Pages whose HTML hides the content but whose site offers it as data.
//
// Reddit: a thread's post and comment tree come from the thread's .json
// endpoint. If that fails the caller scrapes the page as usual.

import { fetchUrl } from "./fetch.js";

const MAX_COMMENTS = 500;
const MAX_DEPTH = 10;

/** The .json URL for a Reddit thread URL, or null if `url` is not one. */
export function redditJsonUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!/^(www\.|old\.|new\.|np\.)?reddit\.com$/i.test(u.hostname)) return null;
  const m = /^\/r\/([A-Za-z0-9_]{2,32})\/comments\/([a-z0-9]{1,12})(?:\/|$)/i.exec(u.pathname);
  if (!m) return null;
  const base = (process.env.RATTLECRAWL_REDDIT_URL ?? "https://www.reddit.com").replace(/\/+$/, "");
  return `${base}/r/${m[1]}/comments/${m[2]}.json?raw_json=1&limit=${MAX_COMMENTS}`;
}

interface Thing { kind?: string; data?: Record<string, unknown> }

const s = (v: unknown) => (typeof v === "string" ? v : "");
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const pts = (v: unknown) => (n(v) === undefined ? "" : ` · ${n(v)} pt${n(v) === 1 ? "" : "s"}`);

function quote(text: string, depth: number): string {
  if (!depth) return text;
  const p = "> ".repeat(depth);
  return text.split("\n").map((l) => (l ? p + l : p.trimEnd())).join("\n");
}

export interface RedditThread { title: string; markdown: string; comments: number; author?: string; subreddit?: string }

export function redditToMarkdown(json: unknown): RedditThread {
  if (!Array.isArray(json) || json.length < 1) throw new Error("not a Reddit thread listing");
  const post = ((json[0] as { data?: { children?: Thing[] } }).data?.children ?? [])[0]?.data;
  if (!post) throw new Error("thread has no post");
  const title = s(post.title);
  let md = `# ${title}\n\n**u/${s(post.author) || "[deleted]"}** · r/${s(post.subreddit)}${pts(post.score)}` +
    (n(post.num_comments) !== undefined ? ` · ${n(post.num_comments)} comments` : "") + "\n\n";
  if (s(post.selftext)) md += s(post.selftext).trim() + "\n\n";
  else if (s(post.url) && !s(post.url).includes(s(post.permalink) || "\u0000")) md += `Link: ${s(post.url)}\n\n`;
  let count = 0;
  const lines: string[] = [];
  const walk = (things: Thing[], depth: number) => {
    for (const t of things) {
      if (count >= MAX_COMMENTS || t.kind !== "t1" || !t.data) continue;
      const d = t.data;
      count++;
      const head = `**u/${s(d.author) || "[deleted]"}**${d.is_submitter ? " [OP]" : ""}${pts(d.score)}`;
      lines.push(quote(`${head}\n${s(d.body).trim()}`, depth));
      const replies = d.replies as { data?: { children?: Thing[] } } | "" | undefined;
      if (replies && typeof replies === "object" && depth + 1 < MAX_DEPTH) walk(replies.data?.children ?? [], depth + 1);
    }
  };
  walk(((json[1] as { data?: { children?: Thing[] } } | undefined)?.data?.children ?? []) as Thing[], 0);
  if (lines.length) md += "---\n\n## Comments\n\n" + lines.join("\n\n") + "\n";
  return { title, markdown: md, comments: count, author: s(post.author) || undefined, subreddit: s(post.subreddit) || undefined };
}

/** The thread at `url` from Reddit's JSON, or null when `url` is not a thread or the fetch fails. */
export async function redditThread(url: string, timeoutMs?: number): Promise<(RedditThread & { status: number }) | null> {
  const api = redditJsonUrl(url);
  if (!api) return null;
  try {
    const r = await fetchUrl(api, { timeoutMs: timeoutMs ?? 15_000, headers: { accept: "application/json" } });
    if (r.status >= 400 || !/json/i.test(r.contentType)) return null;
    return { ...redditToMarkdown(JSON.parse(r.text)), status: r.status };
  } catch {
    return null;
  }
}

/**
 * The address to request for a page, when a site needs a small change to
 * show the page itself. Best Buy's US site answers visitors from other
 * countries with a "select your country" page; its own "United States" link
 * on that page adds intl=nosplash, which is all this does.
 */
export function siteRequestUrl(url: string): string {
  try {
    const u = new URL(url);
    if (/(^|\.)bestbuy\.com$/i.test(u.hostname) && !u.searchParams.has("intl")) {
      u.searchParams.set("intl", "nosplash");
      return u.href;
    }
  } catch {}
  return url;
}
