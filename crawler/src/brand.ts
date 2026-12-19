// Brand identity from a page: name, logo, icons, colours and fonts. Colours
// and fonts are counted across inline styles and same-origin stylesheets.

import { fetchUrl } from "./fetch.js";
import { extractMeta, resolve, scanTags } from "./meta.js";
import { isType, jsonLdNodes, str, type Node as LdNode } from "./jsonld.js";
import type { BrandStyles } from "./render.js";

export interface Brand {
  name?: string;
  description?: string;
  logo?: string;
  favicon?: string;
  ogImage?: string;
  themeColor?: string;
  // From the rendered page when a browser ran: the background of its visible
  // buttons (weighted by area), else the header's background, else the most
  // used link colour. Without a browser: the background of the site's button
  // rules (CSS variables resolved), or a CSS variable named primary, brand or
  // accent; else the theme colour.
  // Unset when the page gives none of these: the most used colour is often
  // not the brand's.
  primary?: string;
  colors: { value: string; count: number }[];
  fonts: { family: string; count: number }[];
  socials: string[];
  /** Why some of this may be missing: a browser or stylesheet that failed. */
  warning?: string;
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

// The site's name from the title, when no structured name exists: the title
// segment that matches the host name, else the last segment.
function nameFromTitle(title: string | undefined, pageUrl: string): string | undefined {
  if (!title) return undefined;
  const parts = title.split(/\s[|–—:-]\s/).map((p) => p.trim()).filter(Boolean);
  const host = new URL(pageUrl).hostname.replace(/^www\./, "").split(".")[0].toLowerCase();
  return parts.find((p) => p.toLowerCase().replace(/[^a-z0-9]/g, "") === host.replace(/[^a-z0-9]/g, "")) ?? parts.at(-1);
}

// An inline <svg> labelled as the site's logo ("Stripe logo", "Stripe"),
// returned as a data: URL.
function inlineLogo(html: string, name: string | undefined): string | undefined {
  if (!name) return undefined;
  const label = new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s+logo)?\\s*$`, "i");
  for (const m of html.matchAll(/<svg\b[^>]*>/gi)) {
    const open = m[0];
    const aria = /aria-label\s*=\s*"([^"]*)"/i.exec(open)?.[1];
    const head = html.slice(m.index! + open.length, m.index! + open.length + 200);
    const title = /^\s*<title[^>]*>([^<]*)<\/title>/i.exec(head)?.[1];
    if (!(aria && label.test(aria)) && !(title && label.test(title))) continue;
    const end = html.indexOf("</svg>", m.index!);
    if (end < 0 || end - m.index! > 64 * 1024) continue;
    return "data:image/svg+xml;base64," + Buffer.from(html.slice(m.index!, end + 6)).toString("base64");
  }
  return undefined;
}

// The primary colour, from the strongest evidence the CSS gives: the
// background of button rules (a rule naming "primary" counts most), with
// var() references resolved; else a custom property named primary, brand or
// accent. Hover, focus and disabled states and gradients are ignored.
function primaryFromCss(css: string): string | undefined {
  const vars = new Map<string, string>();
  for (const m of css.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+)/g)) if (!vars.has(m[1])) vars.set(m[1], m[2].trim());
  const resolve = (v: string, depth = 0): string => {
    if (depth > 6) return v;
    return v.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g, (_, name: string, fallback?: string) =>
      resolve(vars.get(name) ?? fallback ?? "", depth + 1));
  };
  const colours = (raw: string) => {
    const out: string[] = [];
    if (/gradient\(/i.test(raw)) return out;
    for (const m of raw.matchAll(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b|rgba?\([^)]*\)/g)) {
      const c = normColor(m[0]);
      if (c && !isNeutral(c)) out.push(c);
    }
    return out;
  };
  const best = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1])[0]?.[0];
  const buttons = new Map<string, number>();
  const named = new Map<string, number>();
  for (const m of css.matchAll(/([^{}]{1,500})\{([^{}]{0,4000})\}/g)) {
    const [, selector, body] = m;
    if (/(^|[^a-z])(btn|button|cta)([^a-z]|$)|primary/i.test(selector) && !/:(hover|focus|active|disabled)|disabled/i.test(selector)) {
      const weight = /primary/i.test(selector) ? 3 : 1;
      for (const d of body.matchAll(/background(?:-color)?\s*:\s*([^;]+)/gi)) for (const c of colours(resolve(d[1]))) buttons.set(c, (buttons.get(c) ?? 0) + weight);
    }
  }
  for (const [name, value] of vars) if (/primary|brand|accent/i.test(name)) for (const c of colours(resolve(value))) named.set(c, (named.get(c) ?? 0) + 1);
  return best(buttons) ?? best(named);
}

// The logo in the link to the site's home page, which is where most sites
// put it: an inline <svg> (returned as a data: URL) or an <img>.
// "logo" as a word in a link's class, id or label ("mw-logo", "site-logo"),
// not "logout"; and not other companies' logos.
export const LOGO_LINK = /(^|[\s_"'-])logo([\s_"'-]|$)/i;
export const NOT_OWN_LOGO = /customer|partner|client|case-study|logo-?(wall|cloud|grid|carousel)/i;

function homeLinkLogo(html: string, pageUrl: string, base: string): string | undefined {
  const origin = new URL(pageUrl).origin;
  const page = html.slice(0, 2 * 1024 * 1024).replace(/<!--[\s\S]*?-->|<(script|style|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, " ");
  let seen = 0;
  for (const m of page.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>/gi)) {
    if (++seen > 200) break;
    let target: URL;
    try {
      target = new URL(m[1], base);
    } catch {
      continue;
    }
    // The home page ("/" or one locale segment such as "/en-US/"), or any
    // same-site link the markup itself calls the logo.
    const home = /^\/([a-z]{2}(-[a-z]{2,4})?\/?)?$/i.test(target.pathname) && !target.search;
    if (target.origin !== origin || !(home || LOGO_LINK.test(m[0].replace(m[1], "")) && !NOT_OWN_LOGO.test(m[0]))) continue;
    const start = m.index! + m[0].length;
    const end = page.indexOf("</a>", start);
    if (end < 0 || end - start > 64 * 1024) continue;
    const inner = page.slice(start, end);
    const svg = /<svg\b[\s\S]*?<\/svg\s*>/i.exec(inner)?.[0];
    if (svg) return "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64");
    const img = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(inner)?.[1];
    if (img) return resolve(img, base) ?? undefined;
  }
  return undefined;
}

// A colour that can carry a brand: mostly opaque and not grey.
function brandColour(c: string): string | null {
  const alpha = /^rgba\([^)]*,\s*([\d.]+)\s*\)$/.exec(c.trim());
  if (alpha && Number(alpha[1]) < 0.5) return null;
  const hex = normColor(c);
  return hex && !isNeutral(hex) ? hex : null;
}

export function primaryFromComputed(s: BrandStyles | undefined): string | undefined {
  if (!s) return undefined;
  const top = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1])[0]?.[0];
  const buttons = new Map<string, number>();
  for (const b of s.buttons) {
    const c = brandColour(b.background);
    if (c) buttons.set(c, (buttons.get(c) ?? 0) + b.area);
  }
  const header = s.header ? brandColour(s.header) : null;
  return top(buttons) ?? header ?? undefined;
}

// The most used link colour, leaving out the browser's own defaults for
// unstyled links (#0000ee, visited #551a8b).
function linkColour(s: BrandStyles | undefined): string | undefined {
  const links = new Map<string, number>();
  for (const l of s?.links ?? []) {
    const c = brandColour(l.color);
    if (c && c !== "#0000ee" && c !== "#551a8b") links.set(c, (links.get(c) ?? 0) + l.count);
  }
  return [...links].sort((a, b) => b[1] - a[1])[0]?.[0];
}

function isNeutral(hex: string): boolean {
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  return Math.max(r, g, b) - Math.min(r, g, b) < 16;
}

export async function extractBrand(html: string, pageUrl: string, fetchCss = true, computed?: BrandStyles): Promise<Brand> {
  const meta = extractMeta(html, pageUrl);
  const nodes = jsonLdNodes(html);
  const orgTypes = ["Organization", "Corporation", "OnlineBusiness", "LocalBusiness", "NewsMediaOrganization"];
  const org = nodes.find((n) => isType(n, ...orgTypes));
  // A page's publisher is weaker evidence: it can be the site's parent
  // organisation (Wikipedia's is the Wikimedia Foundation).
  const publisher = org ? undefined : nodes.map((n) => n.publisher).find((p): p is LdNode => !!p && typeof p === "object" && !Array.isArray(p) && isType(p as LdNode, ...orgTypes));
  const site = nodes.find((n) => isType(n, "WebSite"));
  const brand: Brand = {
    name: str(org?.name) ?? str(site?.name) ?? meta.ogSiteName ?? nameFromTitle(meta.title, pageUrl) ?? str(publisher?.name),
    description: meta.description ?? meta.ogDescription,
    favicon: meta.favicon,
    ogImage: meta.ogImage,
    colors: [],
    fonts: [],
    socials: [],
  };
  const ldLogo = str(org?.logo, "url");
  if (ldLogo) brand.logo = resolve(ldLogo, meta.base) ?? undefined;
  // A declared logo that is only the favicon loses to a labelled wordmark.
  if (!brand.logo || brand.logo === brand.favicon) brand.logo = inlineLogo(html, brand.name) ?? brand.logo;
  let imgLogo: string | undefined;
  let touchIcon: string | undefined;
  const css: string[] = [];
  const sheets: string[] = [];
  for (const t of scanTags(html)) {
    const a = t.attrs;
    if (t.name === "meta" && (a.name ?? "").toLowerCase() === "theme-color" && a.content) brand.themeColor ??= a.content;
    if (t.name === "link" && /\bstylesheet\b/i.test(a.rel ?? "") && a.href) {
      const u = resolve(a.href, meta.base);
      if (u) sheets.push(u);
    }
    if (t.name === "link" && /apple-touch-icon/i.test(a.rel ?? "") && a.href) touchIcon ??= resolve(a.href, meta.base) ?? undefined;
    // An <img> counts as the logo when its class or id says so, or its alt
    // text is the site's name. Alt text that merely mentions a logo (a photo
    // "in the shape of the logo", a customer's logo) does not.
    if (t.name === "img" && a.src && !imgLogo) {
      const hint = `${a.class ?? ""} ${a.id ?? ""}`.toLowerCase();
      const alt = (a.alt ?? "").trim().toLowerCase();
      const own = brand.name ? [brand.name.toLowerCase(), `${brand.name.toLowerCase()} logo`] : [];
      if (/(^|[\s_-])(site-?|brand-?|header-?|nav-?)?logo([\s_-]|$)/.test(hint) && !/(customer|partner|client|case-study)/.test(hint) || own.includes(alt)) {
        imgLogo = resolve(a.src, meta.base) ?? undefined;
      }
    }
    for (const k of ["fill", "stroke", "stop-color", "color"] as const) if (a[k]) css.push(`${k}:${a[k]}`);
    if (t.name === "a" && a.href && SOCIAL.test(a.href) && !brand.socials.includes(a.href)) brand.socials.push(a.href);
    // Inline styles count towards the colour list but not the primary
    // colour: on product pages they often paint illustrations of other UIs.
    if (a.style) css.push(a.style);
  }
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) css.push(m[1]);
  if (fetchCss) {
    const origin = new URL(pageUrl).origin;
    // Same-origin sheets first; many sites serve CSS from a CDN host.
    const ordered = [...sheets.filter((s) => new URL(s).origin === origin), ...sheets.filter((s) => new URL(s).origin !== origin)];
    const got = await Promise.allSettled(ordered.slice(0, 6).map((s) => fetchUrl(s, { timeoutMs: 8000, maxBytes: 2 * 1024 * 1024 })));
    let failed = 0;
    for (const g of got) {
      if (g.status === "fulfilled" && g.value.status < 400) css.push(g.value.text);
      else failed++;
    }
    if (failed) brand.warning = `${failed} of ${Math.min(ordered.length, 6)} stylesheets could not be fetched`;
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
  const theme = brand.themeColor ? normColor(brand.themeColor) : null;
  // Strongest evidence first: what the rendered page shows on its buttons or
  // header, then the colour the author declared (theme-color), then the
  // stylesheets' button rules and variables, then the link colour.
  brand.primary = primaryFromComputed(computed) ?? (theme && !isNeutral(theme) ? theme : undefined) ?? primaryFromCss(all) ?? linkColour(computed);
  brand.fonts = [...fonts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([family, count]) => ({ family, count }));
  const publisherLogo = str(publisher?.logo, "url");
  const shownLogo = computed?.logo?.svg ? "data:image/svg+xml;base64," + Buffer.from(computed.logo.svg).toString("base64") : computed?.logo?.src;
  brand.logo ??= shownLogo ?? homeLinkLogo(html, pageUrl, meta.base) ?? (publisherLogo ? resolve(publisherLogo, meta.base) ?? undefined : undefined) ?? imgLogo ?? touchIcon ?? brand.favicon;
  return brand;
}
