// robots.txt parsing and matching (RFC 9309: longest match wins, Allow wins
// ties, `*` and `$` wildcards), with one cached copy per origin.

import { fetchUrl } from "./fetch.js";

interface Rule {
  allow: boolean;
  pattern: string;
}

export interface Robots {
  rules: Rule[];
  sitemaps: string[];
  crawlDelay?: number;
}

export function parseRobots(text: string, agent = "rattlecrawl"): Robots {
  const groups: { agents: string[]; rules: Rule[]; delay?: number }[] = [];
  const sitemaps: string[] = [];
  let current: { agents: string[]; rules: Rule[]; delay?: number } | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === "user-agent") {
      if (!lastWasAgent || !current) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === "sitemap") sitemaps.push(value);
    else if (current && (key === "allow" || key === "disallow")) {
      if (value) current.rules.push({ allow: key === "allow", pattern: value });
    } else if (current && key === "crawl-delay") {
      const d = Number(value);
      if (Number.isFinite(d)) current.delay = d;
    }
  }
  const name = agent.toLowerCase();
  const specific = groups.filter((g) => g.agents.some((a) => a !== "*" && name.includes(a)));
  const chosen = specific.length ? specific : groups.filter((g) => g.agents.includes("*"));
  return {
    rules: chosen.flatMap((g) => g.rules),
    sitemaps,
    crawlDelay: chosen.find((g) => g.delay !== undefined)?.delay,
  };
}

function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = new RegExp("^" + body.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + (anchored ? "$" : ""));
  return re.test(path);
}

export function isAllowed(robots: Robots, pathAndQuery: string): boolean {
  let best: Rule | null = null;
  for (const r of robots.rules) {
    if (!matches(r.pattern, pathAndQuery)) continue;
    if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow)) best = r;
  }
  return best ? best.allow : true;
}

const cache = new Map<string, Promise<Robots>>();

export function robotsFor(origin: string): Promise<Robots> {
  let p = cache.get(origin);
  if (!p) {
    p = fetchUrl(origin + "/robots.txt", { timeoutMs: 10_000, maxBytes: 512 * 1024 })
      .then((r) => (r.status >= 200 && r.status < 300 ? parseRobots(r.text) : { rules: [], sitemaps: [] }))
      .catch(() => ({ rules: [], sitemaps: [] }));
    cache.set(origin, p);
  }
  return p;
}

export async function allowedByRobots(url: string): Promise<boolean> {
  const u = new URL(url);
  return isAllowed(await robotsFor(u.origin), u.pathname + u.search);
}
