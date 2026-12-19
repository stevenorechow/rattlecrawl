// Page metadata and link discovery. This reads attributes with a small tag
// scanner rather than a DOM, which is enough for <head> fields and hrefs.

export interface Tag {
  name: string;
  attrs: Record<string, string>;
}

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return ENTITY[e.toLowerCase()] ?? m;
  });
}

// Yields start tags in document order, skipping comments, scripts and styles.
export function* scanTags(html: string, wanted?: Set<string>): Generator<Tag> {
  const re = /<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+[^\s"'>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/g;
  const attrRe = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const name = (m[2] ?? m[1] ?? "").toLowerCase();
    if (!m[2]) {
      if (m[1] && (!wanted || wanted.has(m[1].toLowerCase()))) {
        const open = /^<\w+([^>]*)>/.exec(m[0]);
        yield { name: m[1].toLowerCase(), attrs: parseAttrs(open?.[1] ?? "", attrRe) };
      }
      continue;
    }
    if (wanted && !wanted.has(name)) continue;
    yield { name, attrs: parseAttrs(m[3] ?? "", attrRe) };
  }
}

function parseAttrs(s: string, attrRe: RegExp): Record<string, string> {
  const attrs: Record<string, string> = {};
  attrRe.lastIndex = 0;
  let a: RegExpExecArray | null;
  while ((a = attrRe.exec(s))) {
    const key = a[1].toLowerCase();
    if (!(key in attrs)) attrs[key] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? "");
  }
  return attrs;
}

export function innerText(html: string, tag: string): string | undefined {
  const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}\\s*>`, "i").exec(html);
  return m ? decodeEntities(m[1].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim() : undefined;
}

export function resolve(href: string, base: string): string | null {
  const h = href.trim();
  if (!h || h.startsWith("#") || /^(javascript|mailto|tel|data):/i.test(h)) return null;
  try {
    const u = new URL(h, base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.hash = "";
    return u.href;
  } catch {
    return null;
  }
}

export interface PageMeta {
  title?: string;
  description?: string;
  language?: string;
  canonical?: string;
  keywords?: string;
  author?: string;
  favicon?: string;
  ogTitle?: string;
  ogDescription?: string;
  ogImage?: string;
  ogSiteName?: string;
  ogType?: string;
  publishedTime?: string;
  robots?: string;
  base: string; // effective base URL for relative links
  [key: string]: string | undefined;
}

export function extractMeta(html: string, pageUrl: string): PageMeta {
  let base = pageUrl;
  const meta: PageMeta = { base };
  for (const t of scanTags(html, new Set(["html", "base", "meta", "link"]))) {
    const a = t.attrs;
    if (t.name === "html" && a.lang && !meta.language) meta.language = a.lang;
    else if (t.name === "base" && a.href) {
      try {
        base = new URL(a.href, pageUrl).href;
        meta.base = base;
      } catch {}
    } else if (t.name === "meta") {
      const key = (a.property ?? a.name ?? a["http-equiv"] ?? "").toLowerCase();
      const v = a.content;
      if (!key || v === undefined) continue;
      if (key === "description") meta.description ??= v;
      else if (key === "keywords") meta.keywords ??= v;
      else if (key === "author") meta.author ??= v;
      else if (key === "robots") meta.robots ??= v;
      else if (key === "og:title") meta.ogTitle ??= v;
      else if (key === "og:description") meta.ogDescription ??= v;
      else if (key === "og:image") meta.ogImage ??= resolve(v, base) ?? v;
      else if (key === "og:site_name") meta.ogSiteName ??= v;
      else if (key === "og:type") meta.ogType ??= v;
      else if (key === "article:published_time") meta.publishedTime ??= v;
      else if (key === "content-language") meta.language ??= v;
    } else if (t.name === "link" && a.href) {
      const rel = (a.rel ?? "").toLowerCase().split(/\s+/);
      if (rel.includes("canonical")) meta.canonical ??= resolve(a.href, base) ?? undefined;
      if (rel.includes("icon")) meta.favicon ??= resolve(a.href, base) ?? undefined;
    }
  }
  meta.title = innerText(html, "title") ?? meta.ogTitle;
  if (!meta.favicon) {
    try {
      meta.favicon = new URL("/favicon.ico", base).href;
    } catch {}
  }
  return meta;
}

export interface Link {
  url: string;
  text: string;
}

export function extractLinks(html: string, base: string): Link[] {
  const seen = new Set<string>();
  const out: Link[] = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>|<a\b([^>]*)\/?>/gi;
  const hrefRe = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
  const stripped = html.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped))) {
    const h = hrefRe.exec(m[1] ?? m[3] ?? "");
    if (!h) continue;
    const url = resolve(decodeEntities(h[1] ?? h[2] ?? h[3] ?? ""), base);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, text: decodeEntities((m[2] ?? "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() });
  }
  return out;
}

export function extractImages(html: string, base: string): string[] {
  const seen = new Set<string>();
  for (const t of scanTags(html, new Set(["img", "source"]))) {
    const src = t.attrs.src || t.attrs["data-src"] || (t.attrs.srcset ?? "").split(",")[0]?.trim().split(/\s+/)[0];
    const u = src ? resolve(src, base) : null;
    if (u) seen.add(u);
  }
  return [...seen];
}
