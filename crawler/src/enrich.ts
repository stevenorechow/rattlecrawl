// Facts the page states in structured data, added after the Markdown the
// extractor produced: product identifiers, price, rating and image files from
// JSON-LD, and video details from YouTube's player data. This runs in
// TypeScript after the Rattle converter; it is not part of the proof.
//
// A rating is reported only when the page states one. A product with no
// reviews gets `rating: null`, never 0.

import { decodeEntities, resolve } from "./meta.js";
import { isType, jsonLdNodes, num, str, type Node } from "./jsonld.js";

export interface Rating { value: number; count?: number; best?: number }

export interface ProductInfo {
  name?: string;
  brand?: string;
  sku?: string;
  mpn?: string;
  model?: string;
  gtin?: string;
  color?: string;
  price?: number;
  currency?: string;
  availability?: string;
  rating: Rating | null;
  images: string[];
  details: Record<string, string>;
}

export interface CaptionTrack { language: string; name?: string; url: string; auto: boolean }

export interface VideoInfo {
  id: string;
  title?: string;
  channel?: string;
  channelId?: string;
  lengthSeconds?: number;
  views?: number;
  published?: string;
  description?: string;
  keywords?: string[];
  captions: CaptionTrack[];
}

export interface Enriched {
  markdown: string;
  product?: ProductInfo;
  video?: VideoInfo;
}

const IMAGE_URL = /https?:\/\/[^\s"'<>()\\]+?\.(?:jpe?g|png|webp|avif|gif)(?:\?[^\s"'<>()\\]*)?/gi;
const MAX_IMAGES = 40;

function rating(v: unknown): Rating | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Node;
  const value = num(r.ratingValue);
  const count = num(r.reviewCount) ?? num(r.ratingCount);
  // Schema.org allows a rating object with no reviews behind it; a value with
  // a count of 0 is not a rating.
  if (value === undefined || count === 0) return null;
  return { value, ...(count !== undefined ? { count } : {}), ...(num(r.bestRating) !== undefined ? { best: num(r.bestRating) } : {}) };
}

function unescapeUrl(u: string): string {
  return decodeEntities(u.replace(/\\u0026/gi, "&").replace(/\\\//g, "/"));
}

// Image files of a product: the ones its JSON-LD names, then any image file
// URL in the page that carries one of the product's identifiers.
function productImages(html: string, node: Node, ids: string[], base: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (u: string | undefined) => {
    if (!u || out.length >= MAX_IMAGES) return;
    const abs = resolve(unescapeUrl(u), base);
    if (!abs || !/^https?:/.test(abs)) return;
    const key = abs.replace(/[?#].*$/, "");
    if (seen.has(key)) return;
    seen.add(key);
    out.push(abs);
  };
  const img = node.image;
  for (const x of Array.isArray(img) ? img : [img]) add(str(x, "url"));
  const tokens = ids.filter((t) => t.length >= 4 && /\d/.test(t));
  if (tokens.length) {
    // Script data often escapes slashes ("https:\/\/..."); unescape first.
    for (const m of html.replace(/\\\//g, "/").replace(/\\u0026/gi, "&").matchAll(IMAGE_URL)) {
      const u = unescapeUrl(m[0]);
      if (tokens.some((t) => u.replace(/[?#].*$/, "").includes(t))) add(u);
      if (out.length >= MAX_IMAGES) break;
    }
  }
  return out;
}

function productInfo(html: string, node: Node, base: string): ProductInfo {
  const offers = Array.isArray(node.offers) ? (node.offers[0] as Node | undefined) : (node.offers as Node | undefined);
  const offer = offers && isType(offers, "AggregateOffer") ? { ...offers, price: offers.lowPrice ?? offers.price } : offers;
  const gtin = str(node.gtin13) ?? str(node.gtin) ?? str(node.gtin12) ?? str(node.gtin14) ?? str(node.gtin8);
  const p: ProductInfo = {
    name: str(node.name),
    brand: str(node.brand),
    sku: str(node.sku),
    mpn: str(node.mpn),
    model: str(node.model),
    gtin,
    color: str(node.color),
    price: num(offer?.price),
    currency: str(offer?.priceCurrency),
    availability: str(offer?.availability)?.replace(/^https?:\/\/schema\.org\//, ""),
    rating: rating(node.aggregateRating),
    images: [],
    details: {},
  };
  for (const [k, v] of Object.entries(node)) {
    if (v && typeof v === "object" && isType(v as Node, "PropertyValue")) {
      const val = str((v as Node).value);
      if (val && val !== "N/A") p.details[str((v as Node).name) ?? k] = val;
    }
  }
  const ids = [p.sku, p.mpn, p.model, str(node.productId), str(node.productID)].filter((x): x is string => !!x);
  p.images = productImages(html, node, ids, base);
  return p;
}

function productMarkdown(p: ProductInfo): string {
  const rows: [string, string | undefined][] = [
    ["Name", p.name],
    ["Brand", p.brand],
    ["SKU", p.sku],
    ["Model", p.model ?? p.mpn],
    ["GTIN", p.gtin],
    ["Colour", p.color],
    ["Price", p.price !== undefined ? `${p.price}${p.currency ? " " + p.currency : ""}` : undefined],
    ["Availability", p.availability],
    ["Rating", p.rating ? `${p.rating.value}${p.rating.best ? ` / ${p.rating.best}` : ""}${p.rating.count !== undefined ? ` from ${p.rating.count} reviews` : ""}` : undefined],
    ...Object.entries(p.details).map(([k, v]) => [k, v] as [string, string]),
  ];
  let md = "## Product details\n\n" + rows.filter(([, v]) => v).map(([k, v]) => `- ${k}: ${v}`).join("\n") + "\n";
  if (p.images.length) md += "\n### Images\n\n" + p.images.map((u, i) => `![${p.name ?? "image"} ${i + 1}](${u})`).join("\n") + "\n";
  return md;
}

// The object literal assigned to `name` in an inline script, found by brace
// matching that skips over strings. Bounded so a hostile page cannot stall it.
export function scriptObject(html: string, name: string, maxLen = 8 * 1024 * 1024): unknown {
  const at = html.search(new RegExp(`${name}\\s*=\\s*\\{`));
  if (at < 0) return undefined;
  const start = html.indexOf("{", at);
  let depth = 0;
  let inStr: string | null = null;
  const end = Math.min(html.length, start + maxLen);
  for (let i = start; i < end; i++) {
    const c = html[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === inStr) inStr = null;
      continue;
    }
    if (c === '"' || c === "'") inStr = c;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try {
        return JSON.parse(html.slice(start, i + 1));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function youtubeInfo(html: string): VideoInfo | undefined {
  const pr = scriptObject(html, "ytInitialPlayerResponse") as Node | undefined;
  const vd = pr?.videoDetails as Node | undefined;
  if (!vd || typeof vd.videoId !== "string") return undefined;
  const mf = (pr!.microformat as Node | undefined)?.playerMicroformatRenderer as Node | undefined;
  const tracks = (((pr!.captions as Node | undefined)?.playerCaptionsTracklistRenderer as Node | undefined)?.captionTracks ?? []) as Node[];
  return {
    id: vd.videoId,
    title: str(vd.title),
    channel: str(vd.author),
    channelId: str(vd.channelId),
    lengthSeconds: num(vd.lengthSeconds),
    views: num(vd.viewCount),
    published: str(mf?.publishDate),
    description: typeof vd.shortDescription === "string" ? vd.shortDescription : undefined,
    keywords: Array.isArray(vd.keywords) ? (vd.keywords as unknown[]).filter((k): k is string => typeof k === "string").slice(0, 30) : undefined,
    captions: tracks
      .filter((t) => typeof t.baseUrl === "string" && /^https:\/\/www\.youtube\.com\/api\/timedtext\?/.test(t.baseUrl as string))
      .map((t) => ({
        language: str(t.languageCode) ?? "",
        name: str((t.name as Node | undefined)?.simpleText),
        url: t.baseUrl as string,
        auto: t.kind === "asr",
      })),
  };
}

function duration(s: number): string {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  return (h ? `${h}:${String(m).padStart(2, "0")}` : `${m}`) + `:${String(sec).padStart(2, "0")}`;
}

function videoMarkdown(v: VideoInfo): string {
  const rows: [string, string | undefined][] = [
    ["Title", v.title],
    ["Channel", v.channel],
    ["Length", v.lengthSeconds !== undefined ? duration(v.lengthSeconds) : undefined],
    ["Views", v.views !== undefined ? v.views.toLocaleString("en-US") : undefined],
    ["Published", v.published],
    ["Captions", v.captions.length ? v.captions.map((c) => c.language + (c.auto ? " (auto)" : "")).join(", ") : "none"],
  ];
  let md = "## Video details\n\n" + rows.filter(([, x]) => x).map(([k, x]) => `- ${k}: ${x}`).join("\n") + "\n";
  if (v.description) md += "\n### Description\n\n" + v.description.trim() + "\n";
  return md;
}

export function enrichPage(html: string, url: string, markdown: string): Enriched {
  const out: Enriched = { markdown };
  const extra: string[] = [];
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^(www|m)\./, "");
  } catch {
    return out;
  }
  if (host === "youtube.com" || host === "youtu.be") {
    const v = youtubeInfo(html);
    if (v) {
      out.video = v;
      extra.push(videoMarkdown(v));
    }
  }
  const nodes = jsonLdNodes(html);
  const product = nodes.find((n) => isType(n, "Product", "ProductGroup", "Vehicle", "SoftwareApplication", "Book"));
  if (product) {
    out.product = productInfo(html, product, url);
    extra.push(productMarkdown(out.product));
  }
  if (extra.length) out.markdown = markdown.replace(/\s*$/, "\n\n") + extra.join("\n");
  return out;
}

// Main-content extraction can leave out the page's <h1> when it sits outside
// the chosen container (a question's title above its body, a headline above
// the article). If the Markdown does not open with a top-level heading and
// does not contain the first <h1>'s text near its start, return it with that
// heading added at the top. The heading must also appear in the <title> or
// og:title.
export function restoreTitle(html: string, markdown: string): string | null {
  if (/^\s*# \S/.test(markdown)) return null;
  const clean = (t: string) => decodeEntities(t.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
  // Text inside scripts, styles, templates and comments is not on the page.
  const page = html.slice(0, 4 * 1024 * 1024).replace(/<!--[\s\S]*?-->|<(script|style|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, " ");
  const heads = [...page.matchAll(/<h1\b[^>]*>([\s\S]{0,4000}?)<\/h1\s*>/gi)].slice(0, 20).map((m) => clean(m[1])).filter((t) => t.length >= 3 && t.length <= 300);
  if (!heads.length) return null;
  // Only an <h1> that the <title> or og:title repeats: pages also put <h1>
  // in dialogs, banners and logos. Curly and straight quotes count as equal.
  const norm = (t: string) => t.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');
  const og = /<meta\b[^>]*\bproperty\s*=\s*["']og:title["'][^>]*>/i.exec(page)?.[0];
  const titles = [
    clean(/<title\b[^>]*>([\s\S]{0,2000}?)<\/title\s*>/i.exec(page)?.[1] ?? ""),
    decodeEntities(/\bcontent\s*=\s*"([^"]*)"/i.exec(og ?? "")?.[1] ?? /\bcontent\s*=\s*'([^']*)'/i.exec(og ?? "")?.[1] ?? ""),
  ].map(norm).filter(Boolean);
  const title = heads.find((t) => titles.some((x) => x.includes(norm(t))));
  if (!title) return null;
  const flat = markdown.replace(/[*_`\[\]]/g, "").replace(/\s+/g, " ");
  if (flat.slice(0, 3000).includes(title)) return null;
  return `# ${title}\n\n${markdown}`;
}

// Caption track to text: YouTube's json3 format, one line per caption event,
// prefixed with its start time.
export function captionsToText(json3: string): string {
  const d = JSON.parse(json3) as { events?: { tStartMs?: number; segs?: { utf8?: string }[] }[] };
  const lines: string[] = [];
  for (const e of d.events ?? []) {
    const t = (e.segs ?? []).map((s) => s.utf8 ?? "").join("").replace(/\s+/g, " ").trim();
    if (!t) continue;
    lines.push(`[${duration((e.tStartMs ?? 0) / 1000)}] ${t}`);
  }
  return lines.join("\n");
}

export function pickCaptions(tracks: CaptionTrack[], languages: string[] = []): CaptionTrack | undefined {
  const prefs = [...languages.map((l) => l.toLowerCase().split("-")[0]), "en"];
  for (const lang of prefs) {
    const manual = tracks.find((t) => !t.auto && t.language.toLowerCase().split("-")[0] === lang);
    if (manual) return manual;
    const auto = tracks.find((t) => t.language.toLowerCase().split("-")[0] === lang);
    if (auto) return auto;
  }
  return tracks.find((t) => !t.auto) ?? tracks[0];
}
