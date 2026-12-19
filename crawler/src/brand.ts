// Brand identity from a page: name, logo, icons, colours and fonts. Colours
// and fonts are counted across inline styles and same-origin stylesheets.

import { fetchUrl } from "./fetch.js";
import { extractMeta, resolve, scanTags } from "./meta.js";

export interface Brand {
  name?: string;
  description?: string;
  logo?: string;
  favicon?: string;
  ogImage?: string;
  themeColor?: string;
  colors: { value: string; count: number }[];
  fonts: { family: string; count: number }[];
  socials: string[];
}

const SOCIAL = /^(https?:\/\/)?(www\.)?(twitter\.com|x\.com|github\.com|linkedin\.com|facebook\.com|instagram\.com|youtube\.com|tiktok\.com|mastodon\.social|bsky\.app)\//i;

function normColor(c: string): string | null {
  let v = c.toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(v)) v = "#" + [...v.slice(1)].map((x) => x + x).join("");
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(v);
  if (m) return "#" + [m[1], m[2], m[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("");
  return null;
}

function isNeutral(hex: string): boolean {
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  return Math.max(r, g, b) - Math.min(r, g, b) < 16;
}

export async function extractBrand(html: string, pageUrl: string, fetchCss = true): Promise<Brand> {
  const meta = extractMeta(html, pageUrl);
  const brand: Brand = {
    name: meta.ogSiteName ?? meta.title?.split(/\s[|–—-]\s/).pop()?.trim(),
    description: meta.description ?? meta.ogDescription,
    favicon: meta.favicon,
    ogImage: meta.ogImage,
    colors: [],
    fonts: [],
    socials: [],
  };
  const css: string[] = [];
  const sheets: string[] = [];
  for (const t of scanTags(html)) {
    const a = t.attrs;
    if (t.name === "meta" && (a.name ?? "").toLowerCase() === "theme-color" && a.content) brand.themeColor ??= a.content;
    if (t.name === "link" && /\bstylesheet\b/i.test(a.rel ?? "") && a.href) {
      const u = resolve(a.href, meta.base);
      if (u) sheets.push(u);
    }
    if (t.name === "link" && /apple-touch-icon/i.test(a.rel ?? "") && a.href) brand.logo ??= resolve(a.href, meta.base) ?? undefined;
    if (t.name === "img") {
      const hint = `${a.class ?? ""} ${a.id ?? ""} ${a.alt ?? ""} ${a.src ?? ""}`.toLowerCase();
      if (hint.includes("logo") && a.src) brand.logo = resolve(a.src, meta.base) ?? brand.logo;
    }
    if (t.name === "a" && a.href && SOCIAL.test(a.href) && !brand.socials.includes(a.href)) brand.socials.push(a.href);
    if (a.style) css.push(a.style);
  }
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) css.push(m[1]);
  if (fetchCss) {
    const origin = new URL(pageUrl).origin;
    const sameSite = sheets.filter((s) => new URL(s).origin === origin).slice(0, 4);
    const got = await Promise.allSettled(sameSite.map((s) => fetchUrl(s, { timeoutMs: 8000, maxBytes: 2 * 1024 * 1024 })));
    for (const g of got) if (g.status === "fulfilled" && g.value.status < 400) css.push(g.value.text);
  }
  const all = css.join("\n");
  const colors = new Map<string, number>();
  for (const m of all.matchAll(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b|rgba?\([^)]*\)/g)) {
    const c = normColor(m[0]);
    if (c && !isNeutral(c)) colors.set(c, (colors.get(c) ?? 0) + 1);
  }
  const fonts = new Map<string, number>();
  for (const m of all.matchAll(/font-family\s*:\s*([^;}{]+)/gi)) {
    const first = m[1].split(",")[0].trim().replace(/^["']|["']$/g, "");
    if (first && !first.startsWith("var(") && !/^(inherit|initial|unset)$/i.test(first)) fonts.set(first, (fonts.get(first) ?? 0) + 1);
  }
  brand.colors = [...colors].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([value, count]) => ({ value, count }));
  brand.fonts = [...fonts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([family, count]) => ({ family, count }));
  brand.logo ??= brand.favicon;
  return brand;
}
