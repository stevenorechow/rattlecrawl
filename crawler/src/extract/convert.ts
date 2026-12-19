// HTML to Markdown, over bytes.
//
// This is the reference implementation of the extractor. `extract/src/main.rt` is its port to Rattle, and the two
// must give the same bytes for the same input: `src/test/differential.test.ts` checks that. Keep the two in step,
// and keep this one free of regular expressions and of JavaScript strings, so that the port stays line for line.
//
// The algorithm is one pass of a small tokenizer over the input, which drives a writer. A first pass counts the
// <main> and <article> elements to choose what counts as the page's content.

// Modes: which part of the page is content.
export const MODE_BODY = 0;
export const MODE_MAIN = 1;
export const MODE_ARTICLE = 2;

// Below this many bytes, the main content is taken to be wrong, and the whole body is used.
const FALLBACK_BYTES = 250;
// The deepest nesting that is tracked. Deeper elements are read as plain text.
const MAX_DEPTH = 512;
// The deepest nesting of tables that the first pass tracks.
const MAX_TABLE_DEPTH = 64;
const MAX_ASIDE_DEPTH = 64;
// What the first pass learns of each table, in the order that they start.
const TABLE_HEADED = 1; // It has a <th>, <thead> or <caption>.
const TABLE_NESTED = 2; // It has a table inside it.

// Tags. 0 is any other element.
const T_OTHER = 0, T_A = 1, T_ARTICLE = 2, T_ASIDE = 3, T_B = 4, T_BLOCKQUOTE = 5, T_BR = 6, T_BUTTON = 7,
  T_CAPTION = 8, T_CODE = 9, T_DD = 10, T_DEL = 11, T_DIALOG = 12, T_DIV = 13, T_DL = 14, T_DT = 15, T_EM = 16,
  T_FIGCAPTION = 17, T_FIGURE = 18, T_FOOTER = 19, T_FORM = 20, T_H1 = 21, T_H2 = 22, T_H3 = 23, T_H4 = 24,
  T_H5 = 25, T_H6 = 26, T_HEAD = 27, T_HEADER = 28, T_HR = 29, T_I = 30, T_IFRAME = 31, T_IMG = 32, T_INPUT = 33,
  T_KBD = 34, T_LI = 35, T_MAIN = 36, T_NAV = 37, T_NOSCRIPT = 38, T_OL = 39, T_P = 40, T_PRE = 41, T_S = 42,
  T_SAMP = 43, T_SCRIPT = 44, T_SECTION = 45, T_SELECT = 46, T_STRONG = 47, T_STYLE = 48, T_SVG = 49,
  T_TABLE = 50, T_TBODY = 51, T_TD = 52, T_TEMPLATE = 53, T_TEXTAREA = 54, T_TFOOT = 55, T_TH = 56,
  T_THEAD = 57, T_TITLE = 58, T_TR = 59, T_TT = 60, T_UL = 61, T_CANVAS = 62, T_VIDEO = 63, T_AUDIO = 64,
  T_OBJECT = 65, T_MATH = 66, T_AREA = 67, T_BASE = 68, T_COL = 69, T_EMBED = 70, T_LINK = 71, T_META = 72,
  T_PARAM = 73, T_SOURCE = 74, T_TRACK = 75, T_WBR = 76, T_DETAILS = 77, T_SUMMARY = 78, T_ADDRESS = 79,
  T_CENTER = 80, T_FIELDSET = 81, T_LEGEND = 82, T_XMP = 83, T_NOEMBED = 84, T_NOFRAMES = 85, T_STRIKE = 86,
  T_OPTION = 87, T_HTML = 88, T_BODY = 89;

const TAG_NAMES: [string, number][] = [
  ["a", T_A], ["article", T_ARTICLE], ["aside", T_ASIDE], ["b", T_B], ["blockquote", T_BLOCKQUOTE], ["br", T_BR],
  ["button", T_BUTTON], ["caption", T_CAPTION], ["code", T_CODE], ["dd", T_DD], ["del", T_DEL],
  ["dialog", T_DIALOG], ["div", T_DIV], ["dl", T_DL], ["dt", T_DT], ["em", T_EM], ["figcaption", T_FIGCAPTION],
  ["figure", T_FIGURE], ["footer", T_FOOTER], ["form", T_FORM], ["h1", T_H1], ["h2", T_H2], ["h3", T_H3],
  ["h4", T_H4], ["h5", T_H5], ["h6", T_H6], ["head", T_HEAD], ["header", T_HEADER], ["hr", T_HR], ["i", T_I],
  ["iframe", T_IFRAME], ["img", T_IMG], ["input", T_INPUT], ["kbd", T_KBD], ["li", T_LI], ["main", T_MAIN],
  ["nav", T_NAV], ["noscript", T_NOSCRIPT], ["ol", T_OL], ["p", T_P], ["pre", T_PRE], ["s", T_S],
  ["samp", T_SAMP], ["script", T_SCRIPT], ["section", T_SECTION], ["select", T_SELECT], ["strong", T_STRONG],
  ["style", T_STYLE], ["svg", T_SVG], ["table", T_TABLE], ["tbody", T_TBODY], ["td", T_TD],
  ["template", T_TEMPLATE], ["textarea", T_TEXTAREA], ["tfoot", T_TFOOT], ["th", T_TH], ["thead", T_THEAD],
  ["title", T_TITLE], ["tr", T_TR], ["tt", T_TT], ["ul", T_UL], ["canvas", T_CANVAS], ["video", T_VIDEO],
  ["audio", T_AUDIO], ["object", T_OBJECT], ["math", T_MATH], ["area", T_AREA], ["base", T_BASE],
  ["col", T_COL], ["embed", T_EMBED], ["link", T_LINK], ["meta", T_META], ["param", T_PARAM],
  ["source", T_SOURCE], ["track", T_TRACK], ["wbr", T_WBR], ["details", T_DETAILS], ["summary", T_SUMMARY],
  ["address", T_ADDRESS], ["center", T_CENTER], ["fieldset", T_FIELDSET], ["legend", T_LEGEND], ["xmp", T_XMP],
  ["noembed", T_NOEMBED], ["noframes", T_NOFRAMES], ["strike", T_STRIKE], ["option", T_OPTION],
  ["html", T_HTML], ["body", T_BODY],
];
const TAGS = new Map<string, number>(TAG_NAMES);

// Frame flags.
const F_EMIT = 1; // The element was visible when it opened, so its closing has effects.
const F_SKIP = 2; // Nothing inside is content.
const F_ROOT = 4; // The element is the page's content (a <main> or <article>).
const F_FLAT = 8; // A table inside a table cell, which is read as text.
const F_LINK = 16; // A link whose "[" was written or is pending.
const F_MARK = 32; // An inline marker such as "**" was written or is pending.
const F_LIST = 64; // A list that was opened as a list.
const F_CELL = 128; // A table cell that was opened as a cell.
const F_ROW = 256; // A table row of a real table.
const F_HEADING = 512; // A heading whose "#" marker was written or is pending.
const F_ITEM = 1024; // A list item whose marker was written or is pending.
const F_QUOTE = 2048; // A blockquote that counts in the prefix.
const F_PRE = 4096; // A pre block whose fence was written.
const F_ORDERED = 8192; // An ordered list.
const F_BOLD = 16384; // The marker was "**".
const F_ITALIC = 32768; // The marker was "*".
const F_COUNTED = 65536; // The element counts in boldOpen, italicOpen or codeOpen.
const F_INNER_PRE = 262144; // A pre block inside another, which writes no fence.
const F_SOFT = 131072; // The element is skipped only for its class or id, so a root inside it cancels the skip.

class Frame {
  tag = 0;
  flags = 0;
  // Where the element's pending marker starts, as a length of `pendingOpen`.
  mark = 0;
  // The href's range in the input, for a link.
  start = 0;
  end = 0;
  // Rows of a table, cells of a row, items of an ordered list.
  count = 0;
  // The index of the frame of this row's table, or of this cell's row.
  parent = -1;
}

/** A growable byte buffer. */
export class Bytes {
  data: Uint8Array;
  len = 0;
  constructor(capacity = 256) {
    this.data = new Uint8Array(capacity);
  }
  push(b: number): void {
    if (this.len === this.data.length) {
      const bigger = new Uint8Array(this.data.length * 2);
      bigger.set(this.data);
      this.data = bigger;
    }
    this.data[this.len] = b;
    this.len += 1;
  }
  pushRange(src: Uint8Array, start: number, end: number): void {
    for (let i = start; i < end; i++) this.push(src[i]);
  }
  pushAscii(text: string): void {
    for (let i = 0; i < text.length; i++) this.push(text.charCodeAt(i));
  }
  truncate(len: number): void {
    this.len = len;
  }
  last(): number {
    return this.len > 0 ? this.data[this.len - 1] : -1;
  }
  bytes(): Uint8Array {
    return this.data.slice(0, this.len);
  }
}

/** The attributes that the extractor reads. A range is [start, end) in the input, or -1 when absent. */
class Attrs {
  hrefStart = -1; hrefEnd = -1;
  srcStart = -1; srcEnd = -1;
  dataSrcStart = -1; dataSrcEnd = -1;
  altStart = -1; altEnd = -1;
  classStart = -1; classEnd = -1;
  idStart = -1; idEnd = -1;
  roleMain = false;
  hidden = false;
  ariaHidden = false;
  displayNone = false;
  reset(): void {
    this.hrefStart = -1; this.hrefEnd = -1;
    this.srcStart = -1; this.srcEnd = -1;
    this.dataSrcStart = -1; this.dataSrcEnd = -1;
    this.altStart = -1; this.altEnd = -1;
    this.classStart = -1; this.classEnd = -1;
    this.idStart = -1; this.idEnd = -1;
    this.roleMain = false;
    this.hidden = false;
    this.ariaHidden = false;
    this.displayNone = false;
  }
}

class State {
  input: Uint8Array;
  base: Uint8Array;
  mode: number;
  mainOnly: boolean;
  // The first pass's counts.
  mains = 0;
  articles = 0;
  tables = new Bytes(16);
  tableStack: number[] = [];
  // Per <aside>, in document order: its text bytes and how many of them are link text.
  asideText: number[] = [];
  asideLink: number[] = [];
  asideStack: number[] = [];
  linkOpen = false;
  // The second pass: how many asides have started, and whether the one starting is mostly links.
  asideIndex = 0;
  asideLinky = false;
  // The second pass: how many tables have started.
  tableIndex = 0;
  // The second pass.
  out = new Bytes(4096);
  pendingOpen = new Bytes(64);
  stack: Frame[] = [];
  depth = 0;
  attrs = new Attrs();
  // Newlines owed before the next content: 0, 1 or 2.
  pending = 0;
  atLineStart = true;
  spacePending = false;
  // Whether the pending marker is a list item's, which takes one less level of indent.
  itemPending = false;
  rootOpen = 0;
  skipOpen = 0;
  preDepth = 0;
  preStart = false;
  quoteDepth = 0;
  listDepth = 0;
  cellDepth = 0;
  headingOpen = 0;
  boldOpen = 0;
  italicOpen = 0;
  codeOpen = 0;

  constructor(input: Uint8Array, base: Uint8Array, mode: number, mainOnly: boolean) {
    this.input = input;
    this.base = base;
    this.mode = mode;
    this.mainOnly = mainOnly;
    for (let i = 0; i < MAX_DEPTH; i++) this.stack.push(new Frame());
  }
}

// ---- Characters ----

function isSpace(c: number): boolean {
  return c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c;
}

function isAlpha(c: number): boolean {
  return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
}

function isDigit(c: number): boolean {
  return c >= 0x30 && c <= 0x39;
}

function isAlnum(c: number): boolean {
  return isAlpha(c) || isDigit(c);
}

function lower(c: number): number {
  return c >= 0x41 && c <= 0x5a ? c + 32 : c;
}

/** Whether input[start..end) equals `word`, ignoring ASCII case. `word` is lower case. */
function equalsIgnoringCase(input: Uint8Array, start: number, end: number, word: string): boolean {
  if (end - start !== word.length) return false;
  for (let i = 0; i < word.length; i++) {
    if (lower(input[start + i]) !== word.charCodeAt(i)) return false;
  }
  return true;
}

/** Whether input[start..end) contains `word`, ignoring ASCII case. `word` is lower case. */
function containsIgnoringCase(input: Uint8Array, start: number, end: number, word: string): boolean {
  const n = word.length;
  for (let i = start; i + n <= end; i++) {
    let j = 0;
    while (j < n && lower(input[i + j]) === word.charCodeAt(j)) j++;
    if (j === n) return true;
  }
  return false;
}

/** Whether input[start..end) starts with `word`, ignoring ASCII case. `word` is lower case. */
function startsWithIgnoringCase(input: Uint8Array, start: number, end: number, word: string): boolean {
  if (end - start < word.length) return false;
  return equalsIgnoringCase(input, start, start + word.length, word);
}

function tagOf(input: Uint8Array, start: number, end: number): number {
  if (end - start > 10) return T_OTHER;
  let name = "";
  for (let i = start; i < end; i++) name += String.fromCharCode(lower(input[i]));
  return TAGS.get(name) ?? T_OTHER;
}

function isVoid(tag: number): boolean {
  return tag === T_AREA || tag === T_BASE || tag === T_BR || tag === T_COL || tag === T_EMBED || tag === T_HR ||
    tag === T_IMG || tag === T_INPUT || tag === T_LINK || tag === T_META || tag === T_PARAM || tag === T_SOURCE ||
    tag === T_TRACK || tag === T_WBR;
}

/** Elements whose content is raw text, up to their own end tag. */
function isRawText(tag: number): boolean {
  return tag === T_SCRIPT || tag === T_STYLE || tag === T_TEXTAREA || tag === T_TITLE || tag === T_NOSCRIPT ||
    tag === T_XMP || tag === T_IFRAME || tag === T_NOEMBED || tag === T_NOFRAMES;
}

/** Elements that are never content. */
function isAlwaysSkipped(tag: number): boolean {
  return tag === T_HEAD || tag === T_SCRIPT || tag === T_STYLE || tag === T_NOSCRIPT || tag === T_TEMPLATE ||
    tag === T_SVG || tag === T_MATH || tag === T_IFRAME || tag === T_CANVAS || tag === T_VIDEO || tag === T_AUDIO ||
    tag === T_OBJECT || tag === T_SELECT || tag === T_BUTTON || tag === T_TEXTAREA || tag === T_TITLE ||
    tag === T_DIALOG || tag === T_INPUT || tag === T_OPTION;
}

/** Elements that close an open <p>. */
function closesParagraph(tag: number): boolean {
  return tag === T_P || tag === T_DIV || tag === T_UL || tag === T_OL || tag === T_TABLE || tag === T_PRE ||
    tag === T_BLOCKQUOTE || tag === T_SECTION || tag === T_ARTICLE || tag === T_HEADER || tag === T_FOOTER ||
    tag === T_NAV || tag === T_ASIDE || tag === T_MAIN || tag === T_FORM || tag === T_HR || tag === T_DL ||
    tag === T_FIGURE || tag === T_ADDRESS || tag === T_DETAILS || isHeading(tag);
}

function isHeading(tag: number): boolean {
  return tag >= T_H1 && tag <= T_H6;
}

/** How many newlines a block element puts around itself, or 0 for an inline element. */
function blockBreak(tag: number): number {
  if (tag === T_P || tag === T_SECTION || tag === T_ARTICLE || tag === T_MAIN || tag === T_HEADER ||
    tag === T_FOOTER || tag === T_NAV || tag === T_ASIDE || tag === T_FIGURE || tag === T_DETAILS ||
    tag === T_ADDRESS || tag === T_DL || tag === T_CENTER || tag === T_FIELDSET || tag === T_FORM ||
    tag === T_CAPTION) {
    return 2;
  }
  if (tag === T_DIV || tag === T_DT || tag === T_DD || tag === T_LEGEND || tag === T_FIGCAPTION ||
    tag === T_SUMMARY) {
    return 1;
  }
  return 0;
}

// Words in a class or id that mark boilerplate. A class token is boilerplate if it contains one of the first list,
// or equals one of the second.
// The first list is kept short, since a layout's wrappers often have names like "layout-with-sidebar".
const BOILER_PARTS = [
  "cookie", "breadcrumb", "navbox", "editsection", "skip-link", "skiplink", "sr-only", "visually-hidden",
  "screen-reader",
];
const BOILER_WORDS = [
  "nav", "navbar", "navigation", "menu", "toc", "sidebar", "footer", "header", "masthead", "banner", "ad", "ads",
  "advert", "advertisement", "share", "sharing", "social", "related", "comments", "modal", "popup", "promo",
  "newsletter", "pagination", "hidden", "noprint", "site-header", "site-footer", "site-nav", "subnav",
  // MediaWiki's article message boxes ("This article has multiple issues").
  "ambox",
];

/** Whether a class list or an id, input[start..end), names boilerplate. */
function isBoilerplate(input: Uint8Array, start: number, end: number): boolean {
  let i = start;
  while (i < end) {
    while (i < end && isSpace(input[i])) i++;
    const wordStart = i;
    while (i < end && !isSpace(input[i])) i++;
    if (i > wordStart) {
      for (const part of BOILER_PARTS) {
        if (containsIgnoringCase(input, wordStart, i, part)) return true;
      }
      for (const word of BOILER_WORDS) {
        if (equalsIgnoringCase(input, wordStart, i, word)) return true;
      }
    }
  }
  return false;
}

// ---- Entities ----

/** Named entities, as [name, code point]. */
const ENTITIES: [string, number][] = [
  ["amp", 38], ["lt", 60], ["gt", 62], ["quot", 34], ["apos", 39], ["nbsp", 32], ["copy", 169], ["reg", 174],
  ["trade", 8482], ["mdash", 8212], ["ndash", 8211], ["hellip", 8230], ["lsquo", 8216], ["rsquo", 8217],
  ["ldquo", 8220], ["rdquo", 8221], ["laquo", 171], ["raquo", 187], ["middot", 183], ["bull", 8226],
  ["times", 215], ["divide", 247], ["deg", 176], ["euro", 8364], ["pound", 163], ["yen", 165], ["cent", 162],
  ["sect", 167], ["para", 182], ["shy", 173], ["thinsp", 8201], ["ensp", 8194], ["emsp", 8195],
  ["zwj", 8205], ["zwnj", 8204], ["larr", 8592], ["rarr", 8594], ["uarr", 8593], ["darr", 8595],
  ["harr", 8596], ["le", 8804], ["ge", 8805], ["ne", 8800], ["plusmn", 177], ["frac12", 189], ["frac14", 188],
  ["frac34", 190], ["sup2", 178], ["sup3", 179], ["micro", 181], ["iexcl", 161], ["iquest", 191],
  ["prime", 8242], ["Prime", 8243], ["dagger", 8224], ["Dagger", 8225], ["permil", 8240], ["infin", 8734],
  ["minus", 8722], ["check", 10003],
];

/** Appends a code point as UTF-8. A code point that is out of range or a surrogate becomes U+FFFD. */
function pushCodePoint(out: Bytes, cp: number): void {
  if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) cp = 0xfffd;
  if (cp < 0x80) {
    out.push(cp);
  } else if (cp < 0x800) {
    out.push(0xc0 | (cp >> 6));
    out.push(0x80 | (cp & 0x3f));
  } else if (cp < 0x10000) {
    out.push(0xe0 | (cp >> 12));
    out.push(0x80 | ((cp >> 6) & 0x3f));
    out.push(0x80 | (cp & 0x3f));
  } else {
    out.push(0xf0 | (cp >> 18));
    out.push(0x80 | ((cp >> 12) & 0x3f));
    out.push(0x80 | ((cp >> 6) & 0x3f));
    out.push(0x80 | (cp & 0x3f));
  }
}

/**
 * Decodes the entity that starts at input[i], which is "&". Appends its text to `out` and returns the index after
 * it, or returns `i` and appends nothing if there is no entity there.
 */
function decodeEntity(input: Uint8Array, i: number, end: number, out: Bytes): number {
  let j = i + 1;
  if (j < end && input[j] === 0x23) {
    // "&#": a number.
    j++;
    let hex = false;
    if (j < end && (input[j] === 0x78 || input[j] === 0x58)) {
      hex = true;
      j++;
    }
    const digitsStart = j;
    let cp = 0;
    while (j < end && j - digitsStart < 8) {
      const c = input[j];
      let d = -1;
      if (isDigit(c)) d = c - 0x30;
      else if (hex && c >= 0x61 && c <= 0x66) d = c - 0x61 + 10;
      else if (hex && c >= 0x41 && c <= 0x46) d = c - 0x41 + 10;
      if (d < 0) break;
      cp = cp * (hex ? 16 : 10) + d;
      j++;
    }
    if (j === digitsStart) return i;
    if (j < end && input[j] === 0x3b) j++;
    pushCodePoint(out, cp);
    return j;
  }
  const nameStart = j;
  while (j < end && j - nameStart < 10 && isAlnum(input[j])) j++;
  if (j === nameStart) return i;
  for (const [name, cp] of ENTITIES) {
    if (j - nameStart !== name.length) continue;
    let same = true;
    for (let k = 0; k < name.length; k++) {
      if (input[nameStart + k] !== name.charCodeAt(k)) {
        same = false;
        break;
      }
    }
    if (same) {
      if (j < end && input[j] === 0x3b) j++;
      pushCodePoint(out, cp);
      return j;
    }
  }
  return i;
}

/** Appends input[start..end) with its entities decoded. */
function pushDecoded(input: Uint8Array, start: number, end: number, out: Bytes): void {
  let i = start;
  while (i < end) {
    if (input[i] === 0x26) {
      const next = decodeEntity(input, i, end, out);
      if (next > i) {
        i = next;
        continue;
      }
    }
    out.push(input[i]);
    i++;
  }
}

// ---- URLs ----

/** The length of the scheme of url[0..len), with its ":", or 0 if it has none. */
function schemeLength(url: Uint8Array, len: number): number {
  if (len === 0 || !isAlpha(url[0])) return 0;
  let i = 1;
  while (i < len) {
    const c = url[i];
    if (c === 0x3a) return i + 1;
    if (!(isAlnum(c) || c === 0x2b || c === 0x2d || c === 0x2e)) return 0;
    i++;
  }
  return 0;
}

/** Appends a URL's byte, escaped so that the URL stays one Markdown link target. */
function pushUrlByte(out: Bytes, c: number): void {
  if (c === 0x20) out.pushAscii("%20");
  else if (c === 0x28) out.pushAscii("%28");
  else if (c === 0x29) out.pushAscii("%29");
  else if (c === 0x3c) out.pushAscii("%3C");
  else if (c === 0x3e) out.pushAscii("%3E");
  else if (c === 0x0a || c === 0x0d || c === 0x09) {
    // Browsers drop these from URLs.
  } else out.push(c);
}

/**
 * Appends `ref` resolved against `base`, both absolute or relative URLs as bytes. This follows RFC 3986's
 * resolution, except that it doesn't normalize percent-encoding or case.
 */
function pushResolved(base: Uint8Array, ref: Uint8Array, refLen: number, out: Bytes): void {
  const refScheme = schemeLength(ref, refLen);
  const baseScheme = schemeLength(base, base.length);
  if (refScheme > 0 || baseScheme === 0) {
    for (let i = 0; i < refLen; i++) pushUrlByte(out, ref[i]);
    return;
  }
  // The base's parts: [0, authorityEnd) is "scheme://host", then the path, then "?query", then "#fragment".
  let authorityEnd = baseScheme;
  if (authorityEnd + 1 < base.length && base[authorityEnd] === 0x2f && base[authorityEnd + 1] === 0x2f) {
    authorityEnd += 2;
    while (authorityEnd < base.length && base[authorityEnd] !== 0x2f && base[authorityEnd] !== 0x3f &&
      base[authorityEnd] !== 0x23) {
      authorityEnd++;
    }
  }
  let pathEnd = authorityEnd;
  while (pathEnd < base.length && base[pathEnd] !== 0x3f && base[pathEnd] !== 0x23) pathEnd++;
  let queryEnd = pathEnd;
  while (queryEnd < base.length && base[queryEnd] !== 0x23) queryEnd++;

  if (refLen >= 2 && ref[0] === 0x2f && ref[1] === 0x2f) {
    // "//host/path": the base's scheme.
    for (let i = 0; i < baseScheme; i++) out.push(base[i]);
    for (let i = 0; i < refLen; i++) pushUrlByte(out, ref[i]);
    return;
  }
  if (refLen >= 1 && ref[0] === 0x3f) {
    for (let i = 0; i < pathEnd; i++) out.push(base[i]);
    for (let i = 0; i < refLen; i++) pushUrlByte(out, ref[i]);
    return;
  }
  if (refLen >= 1 && ref[0] === 0x23) {
    for (let i = 0; i < queryEnd; i++) out.push(base[i]);
    for (let i = 0; i < refLen; i++) pushUrlByte(out, ref[i]);
    return;
  }
  // A path. Join it to the base's folder, then remove "." and ".." segments.
  const path = new Bytes(64);
  if (refLen >= 1 && ref[0] === 0x2f) {
    // From the root.
  } else {
    let lastSlash = -1;
    for (let i = authorityEnd; i < pathEnd; i++) {
      if (base[i] === 0x2f) lastSlash = i;
    }
    if (lastSlash < 0) path.push(0x2f);
    else path.pushRange(base, authorityEnd, lastSlash + 1);
  }
  // The ref's path ends at its "?" or "#".
  let refPathEnd = 0;
  while (refPathEnd < refLen && ref[refPathEnd] !== 0x3f && ref[refPathEnd] !== 0x23) refPathEnd++;
  path.pushRange(ref, 0, refPathEnd);

  for (let i = 0; i < authorityEnd; i++) out.push(base[i]);
  // Copy the path segment by segment. `starts` holds where each written segment starts in `out`.
  const starts: number[] = [];
  let i = 0;
  const p = path.data;
  const plen = path.len;
  while (i < plen) {
    // Each segment starts after a "/".
    if (p[i] === 0x2f) i++;
    const segStart = i;
    while (i < plen && p[i] !== 0x2f) i++;
    const segLen = i - segStart;
    const last = i >= plen;
    if (segLen === 1 && p[segStart] === 0x2e) {
      if (last) out.push(0x2f);
      continue;
    }
    if (segLen === 2 && p[segStart] === 0x2e && p[segStart + 1] === 0x2e) {
      if (starts.length > 0) {
        const s = starts.pop() as number;
        out.truncate(s);
      }
      if (last) out.push(0x2f);
      continue;
    }
    starts.push(out.len);
    out.push(0x2f);
    for (let k = segStart; k < i; k++) pushUrlByte(out, p[k]);
  }
  if (plen === 0) out.push(0x2f);
  for (let k = refPathEnd; k < refLen; k++) pushUrlByte(out, ref[k]);
}

// ---- The tokenizer ----

/** Parses a start tag's attributes from `i`, which is after its name. Returns the index of its ">", or `end`. */
function parseAttrs(input: Uint8Array, i: number, end: number, attrs: Attrs): number {
  attrs.reset();
  while (i < end) {
    while (i < end && (isSpace(input[i]) || input[i] === 0x2f)) i++;
    if (i >= end || input[i] === 0x3e) return i;
    const nameStart = i;
    while (i < end && !isSpace(input[i]) && input[i] !== 0x3d && input[i] !== 0x3e && input[i] !== 0x2f) i++;
    const nameEnd = i;
    while (i < end && isSpace(input[i])) i++;
    let valueStart = -1;
    let valueEnd = -1;
    if (i < end && input[i] === 0x3d) {
      i++;
      while (i < end && isSpace(input[i])) i++;
      if (i < end && (input[i] === 0x22 || input[i] === 0x27)) {
        const quote = input[i];
        i++;
        valueStart = i;
        while (i < end && input[i] !== quote) i++;
        valueEnd = i;
        if (i < end) i++;
      } else {
        valueStart = i;
        while (i < end && !isSpace(input[i]) && input[i] !== 0x3e) i++;
        valueEnd = i;
      }
    }
    if (nameEnd === nameStart) {
      i++;
      continue;
    }
    if (equalsIgnoringCase(input, nameStart, nameEnd, "href")) {
      attrs.hrefStart = valueStart; attrs.hrefEnd = valueEnd;
    } else if (equalsIgnoringCase(input, nameStart, nameEnd, "src")) {
      attrs.srcStart = valueStart; attrs.srcEnd = valueEnd;
    } else if (equalsIgnoringCase(input, nameStart, nameEnd, "data-src")) {
      attrs.dataSrcStart = valueStart; attrs.dataSrcEnd = valueEnd;
    } else if (equalsIgnoringCase(input, nameStart, nameEnd, "alt")) {
      attrs.altStart = valueStart; attrs.altEnd = valueEnd;
    } else if (equalsIgnoringCase(input, nameStart, nameEnd, "class")) {
      attrs.classStart = valueStart; attrs.classEnd = valueEnd;
    } else if (equalsIgnoringCase(input, nameStart, nameEnd, "id")) {
      attrs.idStart = valueStart; attrs.idEnd = valueEnd;
    } else if (equalsIgnoringCase(input, nameStart, nameEnd, "role")) {
      attrs.roleMain = valueStart >= 0 && equalsIgnoringCase(input, valueStart, valueEnd, "main");
    } else if (equalsIgnoringCase(input, nameStart, nameEnd, "hidden")) {
      attrs.hidden = true;
    } else if (equalsIgnoringCase(input, nameStart, nameEnd, "aria-hidden")) {
      attrs.ariaHidden = valueStart >= 0 && equalsIgnoringCase(input, valueStart, valueEnd, "true");
    } else if (equalsIgnoringCase(input, nameStart, nameEnd, "style")) {
      attrs.displayNone = valueStart >= 0 && (containsIgnoringCase(input, valueStart, valueEnd, "display:none") ||
        containsIgnoringCase(input, valueStart, valueEnd, "display: none"));
    }
  }
  return i;
}

/** Finds `</name` from `i`, ignoring case, where `name` ends there. Returns its index, or `end`. */
function findEndTag(input: Uint8Array, i: number, end: number, nameStart: number, nameEnd: number): number {
  const n = nameEnd - nameStart;
  while (i + 1 < end) {
    if (input[i] === 0x3c && input[i + 1] === 0x2f && i + 2 + n <= end) {
      let k = 0;
      while (k < n && lower(input[i + 2 + k]) === lower(input[nameStart + k])) k++;
      if (k === n && (i + 2 + n === end || !isAlnum(input[i + 2 + n]))) return i;
    }
    i++;
  }
  return end;
}

/** Finds the byte `c` from `i`. Returns its index, or `end`. */
function find(input: Uint8Array, i: number, end: number, c: number): number {
  while (i < end && input[i] !== c) i++;
  return i;
}

/** The first pass's view of a start tag. */
function countStartTag(s: State, tag: number): void {
  if (tag === T_MAIN || s.attrs.roleMain) s.mains++;
  if (tag === T_ARTICLE) s.articles++;
  if (tag === T_TABLE) {
    for (const k of s.tableStack) s.tables.data[k] |= TABLE_NESTED;
    if (s.tableStack.length < MAX_TABLE_DEPTH) s.tableStack.push(s.tables.len);
    s.tables.push(0);
  } else if ((tag === T_TH || tag === T_THEAD || tag === T_CAPTION) && s.tableStack.length > 0) {
    s.tables.data[s.tableStack[s.tableStack.length - 1]] |= TABLE_HEADED;
  }
  if (tag === T_ASIDE) {
    if (s.asideStack.length < MAX_ASIDE_DEPTH) s.asideStack.push(s.asideText.length);
    s.asideText.push(0);
    s.asideLink.push(0);
  } else if (tag === T_A) {
    s.linkOpen = true;
  }
}

/** The first pass's view of an end tag. */
function countEndTag(s: State, tag: number): void {
  if (tag === T_TABLE && s.tableStack.length > 0) s.tableStack.pop();
  else if (tag === T_ASIDE && s.asideStack.length > 0) s.asideStack.pop();
  else if (tag === T_A) s.linkOpen = false;
}

/** The first pass's view of text: its non-space bytes count toward every open aside, and as link text inside <a>. */
function countText(s: State, start: number, end: number): void {
  if (s.asideStack.length === 0) return;
  let n = 0;
  for (let i = start; i < end; i++) if (!isSpace(s.input[i])) n++;
  for (const k of s.asideStack) {
    s.asideText[k] += n;
    if (s.linkOpen) s.asideLink[k] += n;
  }
}

/** Runs the tokenizer over the whole input. Pass 1 only counts roots; pass 2 writes Markdown. */
function walk(s: State, pass: number): void {
  const input = s.input;
  const end = input.length;
  let i = 0;
  while (i < end) {
    if (input[i] !== 0x3c) {
      const textStart = i;
      i = find(input, i, end, 0x3c);
      if (pass === 2) onText(s, textStart, i);
      else countText(s, textStart, i);
      continue;
    }
    // A comment.
    if (i + 3 < end && input[i + 1] === 0x21 && input[i + 2] === 0x2d && input[i + 3] === 0x2d) {
      let j = i + 4;
      while (j + 2 < end && !(input[j] === 0x2d && input[j + 1] === 0x2d && input[j + 2] === 0x3e)) j++;
      i = j + 2 < end ? j + 3 : end;
      continue;
    }
    // A doctype, CDATA or processing instruction.
    if (i + 1 < end && (input[i + 1] === 0x21 || input[i + 1] === 0x3f)) {
      const close = find(input, i, end, 0x3e);
      i = close < end ? close + 1 : end;
      continue;
    }
    // An end tag.
    if (i + 2 < end && input[i + 1] === 0x2f && isAlpha(input[i + 2])) {
      const nameStart = i + 2;
      let j = nameStart;
      while (j < end && (isAlnum(input[j]) || input[j] === 0x2d)) j++;
      const tag = tagOf(input, nameStart, j);
      const close = find(input, j, end, 0x3e);
      i = close < end ? close + 1 : end;
      if (pass === 2) onEndTag(s, tag);
      else countEndTag(s, tag);
      continue;
    }
    // A start tag.
    if (i + 1 < end && isAlpha(input[i + 1])) {
      const nameStart = i + 1;
      let j = nameStart;
      while (j < end && (isAlnum(input[j]) || input[j] === 0x2d || input[j] === 0x3a)) j++;
      const nameEnd = j;
      const tag = tagOf(input, nameStart, nameEnd);
      const close = parseAttrs(input, j, end, s.attrs);
      const selfClosing = close < end && close > nameEnd && input[close - 1] === 0x2f;
      i = close < end ? close + 1 : end;
      if (pass === 1) {
        countStartTag(s, tag);
      } else {
        onStartTag(s, tag, selfClosing);
      }
      if (isRawText(tag) && !selfClosing) {
        const endTag = findEndTag(input, i, end, nameStart, nameEnd);
        if (pass === 2 && tag !== T_SCRIPT && tag !== T_STYLE && !isAlwaysSkipped(tag)) onText(s, i, endTag);
        i = endTag < end ? find(input, endTag, end, 0x3e) : end;
        i = i < end ? i + 1 : end;
        if (pass === 2) onEndTag(s, tag);
      }
      continue;
    }
    // A "<" that starts no tag is text.
    if (pass === 2) onText(s, i, i + 1);
    i++;
  }
}

// ---- The writer ----

function visible(s: State): boolean {
  return (s.mode === MODE_BODY || s.rootOpen > 0) && s.skipOpen === 0;
}

/** Asks for `n` newlines before the next content. Inside a heading or a table cell, a break is a space. */
function requestBreak(s: State, n: number): void {
  if (s.preDepth > 0) return;
  if (s.cellDepth > 0 || s.headingOpen > 0) {
    s.spacePending = true;
    return;
  }
  if (s.pending < n) s.pending = n;
}

function writePrefix(s: State): void {
  for (let q = 0; q < s.quoteDepth; q++) s.out.pushAscii("> ");
  let indent = s.listDepth;
  if (s.itemPending && indent > 0) indent--;
  for (let k = 0; k < indent; k++) s.out.pushAscii("  ");
}

/** Writes the owed newlines and the line's prefix, if a line has to start. */
function beginLine(s: State): void {
  if (s.pending > 0) {
    if (s.out.len > 0) {
      for (let k = 0; k < s.pending; k++) s.out.push(0x0a);
    }
    s.pending = 0;
    s.atLineStart = true;
  }
  if (s.atLineStart) {
    writePrefix(s);
    s.atLineStart = false;
    s.spacePending = false;
  }
}

/** Gets ready to write content: the owed newlines, the prefix or a space, and pending markers. */
function ensureContent(s: State): void {
  if (s.pending > 0 || s.atLineStart) {
    beginLine(s);
  } else if (s.spacePending) {
    s.out.push(0x20);
  }
  s.spacePending = false;
  if (s.pendingOpen.len > 0) {
    s.out.pushRange(s.pendingOpen.data, 0, s.pendingOpen.len);
    s.pendingOpen.truncate(0);
  }
  s.itemPending = false;
}

/** Writes one byte of text, outside <pre>. */
function emitTextByte(s: State, c: number): void {
  if (isSpace(c)) {
    s.spacePending = true;
    return;
  }
  ensureContent(s);
  if (c === 0x7c && s.cellDepth > 0) s.out.push(0x5c);
  s.out.push(c);
}

/** Writes one byte of text, inside <pre>. */
function emitPreByte(s: State, c: number): void {
  if (s.preStart) {
    s.preStart = false;
    if (c === 0x0a) return;
  }
  if (c === 0x0d) return;
  if (c === 0x0a) {
    s.out.push(0x0a);
    s.atLineStart = true;
    return;
  }
  if (s.atLineStart) {
    writePrefix(s);
    s.atLineStart = false;
  }
  s.out.push(c);
}

function onText(s: State, start: number, end: number): void {
  if (!visible(s)) return;
  const input = s.input;
  let i = start;
  // Entities decode into this, one at a time.
  const decoded = new Bytes(8);
  while (i < end) {
    let c = input[i];
    if (c === 0x26) {
      decoded.truncate(0);
      const next = decodeEntity(input, i, end, decoded);
      if (next > i) {
        for (let k = 0; k < decoded.len; k++) {
          if (s.preDepth > 0) emitPreByte(s, decoded.data[k]);
          else emitTextByte(s, decoded.data[k]);
        }
        i = next;
        continue;
      }
    }
    if (s.preDepth > 0) emitPreByte(s, c);
    else emitTextByte(s, c);
    i++;
  }
}

/** Opens an inline marker such as "**", which is written only if content follows. */
function openMarker(s: State, frame: Frame, marker: string): void {
  frame.mark = s.pendingOpen.len;
  s.pendingOpen.pushAscii(marker);
}

/** Closes an inline marker. Returns whether it was written, so that its closing has to be too. */
function closeMarker(s: State, frame: Frame): boolean {
  if (s.pendingOpen.len > frame.mark) {
    s.pendingOpen.truncate(frame.mark);
    return false;
  }
  return true;
}

/** The index of the nearest frame below `top` with one of the tags, stopping at one of `stops`. -1 if none. */
function findFrame(s: State, top: number, tag1: number, tag2: number, stop1: number, stop2: number): number {
  let k = top - 1;
  while (k >= 0) {
    const t = s.stack[k].tag;
    if (t === tag1 || t === tag2) return k;
    if (t === stop1 || t === stop2) return -1;
    k--;
  }
  return -1;
}

/** Pops frames down to and including the one at `index`. */
function popTo(s: State, index: number): void {
  while (s.depth > index) {
    s.depth--;
    closeFrame(s, s.stack[s.depth]);
  }
}

/** Closes what a start tag implies, as HTML's parser does for unclosed <p>, <li>, <tr> and cells. */
function closeImplied(s: State, tag: number): void {
  if (closesParagraph(tag) && s.depth > 0 && s.stack[s.depth - 1].tag === T_P) popTo(s, s.depth - 1);
  if (tag === T_A) {
    const k = findFrame(s, s.depth, T_A, T_A, -1, -1);
    if (k >= 0) popTo(s, k);
  } else if (tag === T_LI) {
    const k = findFrame(s, s.depth, T_LI, T_LI, T_UL, T_OL);
    if (k >= 0) popTo(s, k);
  } else if (tag === T_DT || tag === T_DD) {
    const k = findFrame(s, s.depth, T_DT, T_DD, T_DL, T_DL);
    if (k >= 0) popTo(s, k);
  } else if (tag === T_TR) {
    const k = findFrame(s, s.depth, T_TR, T_TR, T_TABLE, T_TABLE);
    if (k >= 0) popTo(s, k);
  } else if (tag === T_TD || tag === T_TH) {
    const k = findFrame(s, s.depth, T_TD, T_TH, T_TR, T_TABLE);
    if (k >= 0) popTo(s, k);
  } else if (tag === T_THEAD || tag === T_TBODY || tag === T_TFOOT) {
    const k = findFrame(s, s.depth, T_TR, T_TR, T_TABLE, T_TABLE);
    if (k >= 0) popTo(s, k);
    const k2 = findFrame(s, s.depth, T_THEAD, T_TBODY, T_TABLE, T_TFOOT);
    if (k2 >= 0) popTo(s, k2);
  }
}

const SKIP_NONE = 0;
const SKIP_HARD = 1;
const SKIP_SOFT = 2;

/** Whether the element that just started is skipped: not, for good, or only for its class or id. */
function skipKind(s: State, tag: number, root: boolean): number {
  const a = s.attrs;
  if (isAlwaysSkipped(tag) || a.hidden || a.ariaHidden || a.displayNone) return SKIP_HARD;
  if (!s.mainOnly || root) return SKIP_NONE;
  if (tag === T_NAV || tag === T_FOOTER) return SKIP_HARD;
  // An <aside> outside the main content is a sidebar. Inside it, an aside often holds the content itself (a recipe's
  // ingredients, a byline, a product's buy box), so it goes only if it is mostly links or its class or id says so.
  if (tag === T_ASIDE && (s.rootOpen === 0 || s.asideLinky)) return SKIP_HARD;
  if (tag === T_HEADER && s.rootOpen === 0) return SKIP_HARD;
  if (tag === T_HTML || tag === T_BODY || tag === T_MAIN) return SKIP_NONE;
  if (a.classStart >= 0 && isBoilerplate(s.input, a.classStart, a.classEnd)) return SKIP_SOFT;
  if (a.idStart >= 0 && isBoilerplate(s.input, a.idStart, a.idEnd)) return SKIP_SOFT;
  return SKIP_NONE;
}

/** A root opened: the frames that skip only for their class or id stop skipping. */
function cancelSoftSkips(s: State): void {
  for (let k = 0; k < s.depth; k++) {
    const frame = s.stack[k];
    if ((frame.flags & F_SOFT) !== 0 && (frame.flags & F_SKIP) !== 0) {
      frame.flags &= ~F_SKIP;
      s.skipOpen--;
    }
  }
}

function onStartTag(s: State, tag: number, selfClosing: boolean): void {
  let dataTable = false;
  if (tag === T_TABLE) {
    const k = s.tableIndex;
    s.tableIndex++;
    dataTable = k < s.tables.len && s.tables.data[k] === TABLE_HEADED;
  }
  s.asideLinky = false;
  if (tag === T_ASIDE) {
    const k = s.asideIndex;
    s.asideIndex++;
    // More than half its text is link text: a list of links to elsewhere.
    s.asideLinky = k < s.asideText.length && s.asideLink[k] > Math.floor(s.asideText[k] / 2);
  }
  if (tag === T_HTML || tag === T_BODY) return;
  closeImplied(s, tag);
  if (isVoid(tag)) {
    if (visible(s)) openVoid(s, tag);
    return;
  }
  if (selfClosing && (tag === T_OTHER || tag === T_SVG || tag === T_MATH)) return;
  if (s.depth >= MAX_DEPTH) return;
  const frame = s.stack[s.depth];
  frame.tag = tag;
  frame.flags = 0;
  frame.mark = 0;
  frame.start = -1;
  frame.end = -1;
  frame.count = 0;
  frame.parent = -1;
  s.depth++;
  const root = (s.mode === MODE_MAIN && (tag === T_MAIN || s.attrs.roleMain)) ||
    (s.mode === MODE_ARTICLE && tag === T_ARTICLE);
  if (root) {
    frame.flags |= F_ROOT;
    s.rootOpen++;
    cancelSoftSkips(s);
  }
  const skip = skipKind(s, tag, root);
  if (skip !== SKIP_NONE) {
    frame.flags |= F_SKIP;
    if (skip === SKIP_SOFT) frame.flags |= F_SOFT;
    s.skipOpen++;
    return;
  }
  if (!visible(s)) return;
  frame.flags |= F_EMIT;
  if (tag === T_TABLE && !dataTable) {
    // A table for layout: its rows are blocks, and its cells are text.
    frame.flags |= F_FLAT;
    requestBreak(s, 2);
    return;
  }
  openFrame(s, frame, tag);
}

function openVoid(s: State, tag: number): void {
  if (tag === T_BR) {
    if (s.preDepth > 0) {
      emitPreByte(s, 0x0a);
    } else if (s.cellDepth > 0 || s.headingOpen > 0) {
      s.spacePending = true;
    } else if (s.pending < 2) {
      s.pending++;
    }
  } else if (tag === T_HR) {
    if (s.preDepth > 0 || s.cellDepth > 0) return;
    requestBreak(s, 2);
    beginLine(s);
    s.out.pushAscii("---");
    requestBreak(s, 2);
  } else if (tag === T_IMG) {
    if (s.preDepth > 0) return;
    writeImage(s);
  }
}

function writeImage(s: State): void {
  const a = s.attrs;
  const input = s.input;
  let start = a.srcStart;
  let end = a.srcEnd;
  if (start < 0 || end === start || startsWithIgnoringCase(input, start, end, "data:")) {
    start = a.dataSrcStart;
    end = a.dataSrcEnd;
  }
  if (start < 0 || end === start || startsWithIgnoringCase(input, start, end, "data:")) return;
  ensureContent(s);
  s.out.pushAscii("![");
  if (a.altStart >= 0) {
    const alt = new Bytes(64);
    pushDecoded(input, a.altStart, a.altEnd, alt);
    let space = false;
    for (let k = 0; k < alt.len; k++) {
      const c = alt.data[k];
      if (isSpace(c)) {
        space = true;
      } else if (c !== 0x5b && c !== 0x5d) {
        if (space && s.out.last() !== 0x5b) s.out.push(0x20);
        space = false;
        s.out.push(c);
      }
    }
  }
  s.out.pushAscii("](");
  writeUrl(s, start, end);
  s.out.push(0x29);
}

/** Writes the URL in input[start..end), decoded and resolved against the base. */
function writeUrl(s: State, start: number, end: number): void {
  const ref = new Bytes(128);
  // Trim it, and decode its entities.
  let i = start;
  while (i < end && isSpace(s.input[i])) i++;
  let j = end;
  while (j > i && isSpace(s.input[j - 1])) j--;
  pushDecoded(s.input, i, j, ref);
  pushResolved(s.base, ref.data, ref.len, s.out);
}

/** Whether a link's href, input[start..end), leads anywhere worth a link. */
function isLinkTarget(input: Uint8Array, start: number, end: number): boolean {
  let i = start;
  while (i < end && isSpace(input[i])) i++;
  if (i >= end) return false;
  if (input[i] === 0x23) return false;
  if (startsWithIgnoringCase(input, i, end, "javascript:")) return false;
  return true;
}

/** Copies the language of a code block from a class such as "language-rust" or "lang-rust". */
function writeLanguage(s: State): void {
  const a = s.attrs;
  if (a.classStart < 0) return;
  const input = s.input;
  let i = a.classStart;
  while (i < a.classEnd) {
    while (i < a.classEnd && isSpace(input[i])) i++;
    const wordStart = i;
    while (i < a.classEnd && !isSpace(input[i])) i++;
    let from = -1;
    if (startsWithIgnoringCase(input, wordStart, i, "language-")) from = wordStart + 9;
    else if (startsWithIgnoringCase(input, wordStart, i, "lang-")) from = wordStart + 5;
    if (from >= 0) {
      for (let k = from; k < i; k++) {
        const c = input[k];
        if (isAlnum(c) || c === 0x2d || c === 0x5f || c === 0x2b || c === 0x23) s.out.push(c);
      }
      return;
    }
  }
}

function openFrame(s: State, frame: Frame, tag: number): void {
  const a = s.attrs;
  const inPre = s.preDepth > 0;
  if (isHeading(tag)) {
    requestBreak(s, 2);
    if (s.cellDepth === 0 && s.headingOpen === 0 && !inPre) {
      frame.flags |= F_HEADING;
      s.headingOpen++;
      openMarker(s, frame, "######".slice(0, tag - T_H1 + 1) + " ");
    }
    return;
  }
  const n = blockBreak(tag);
  if (n > 0) {
    requestBreak(s, n);
    return;
  }
  if (inPre) {
    if (tag === T_PRE) {
      s.preDepth++;
      frame.flags |= F_PRE | F_INNER_PRE;
    }
    return;
  }
  switch (tag) {
    case T_A:
      if (a.hrefStart >= 0 && isLinkTarget(s.input, a.hrefStart, a.hrefEnd)) {
        frame.flags |= F_LINK;
        frame.start = a.hrefStart;
        frame.end = a.hrefEnd;
        openMarker(s, frame, "[");
      }
      return;
    case T_STRONG:
    case T_B:
      if (s.boldOpen === 0) {
        frame.flags |= F_MARK | F_BOLD;
        openMarker(s, frame, "**");
      }
      frame.flags |= F_COUNTED;
      s.boldOpen++;
      return;
    case T_EM:
    case T_I:
      if (s.italicOpen === 0) {
        frame.flags |= F_MARK | F_ITALIC;
        openMarker(s, frame, "*");
      }
      frame.flags |= F_COUNTED;
      s.italicOpen++;
      return;
    case T_DEL:
    case T_S:
    case T_STRIKE:
      frame.flags |= F_MARK;
      openMarker(s, frame, "~~");
      return;
    case T_CODE:
    case T_KBD:
    case T_SAMP:
    case T_TT:
      if (s.codeOpen === 0) {
        frame.flags |= F_MARK;
        openMarker(s, frame, "`");
      }
      frame.flags |= F_COUNTED;
      s.codeOpen++;
      return;
    case T_PRE:
      if (s.cellDepth > 0) return;
      requestBreak(s, 2);
      ensureContent(s);
      s.out.pushAscii("```");
      writeLanguage(s);
      s.out.push(0x0a);
      s.atLineStart = true;
      s.preDepth++;
      s.preStart = true;
      frame.flags |= F_PRE;
      return;
    case T_BLOCKQUOTE:
      if (s.cellDepth > 0) return;
      requestBreak(s, 2);
      s.quoteDepth++;
      frame.flags |= F_QUOTE;
      return;
    case T_UL:
    case T_OL:
      if (s.cellDepth > 0) return;
      requestBreak(s, s.listDepth === 0 ? 2 : 1);
      s.listDepth++;
      frame.flags |= F_LIST;
      if (tag === T_OL) frame.flags |= F_ORDERED;
      return;
    case T_LI: {
      if (s.cellDepth > 0) {
        s.spacePending = true;
        return;
      }
      requestBreak(s, 1);
      const k = findFrame(s, s.depth - 1, T_UL, T_OL, -1, -1);
      frame.flags |= F_ITEM;
      if (k >= 0 && (s.stack[k].flags & F_ORDERED) !== 0) {
        s.stack[k].count++;
        openMarker(s, frame, String(s.stack[k].count) + ". ");
      } else {
        openMarker(s, frame, "- ");
      }
      s.itemPending = true;
      return;
    }
    case T_TABLE:
      if (s.cellDepth > 0) {
        frame.flags |= F_FLAT;
        return;
      }
      requestBreak(s, 2);
      return;
    case T_TR: {
      const k = findFrame(s, s.depth - 1, T_TABLE, T_TABLE, -1, -1);
      if (k < 0 || (s.stack[k].flags & (F_FLAT | F_EMIT)) !== F_EMIT || s.cellDepth > 0) {
        requestBreak(s, 1);
        return;
      }
      requestBreak(s, 1);
      frame.flags |= F_ROW;
      frame.parent = k;
      return;
    }
    case T_TD:
    case T_TH: {
      const k = findFrame(s, s.depth - 1, T_TR, T_TR, T_TABLE, T_TABLE);
      if (k < 0 || (s.stack[k].flags & F_ROW) === 0 || s.cellDepth > 0) {
        s.spacePending = true;
        return;
      }
      const row = s.stack[k];
      s.spacePending = false;
      if (row.count === 0) {
        beginLine(s);
        s.out.push(0x7c);
      }
      s.out.push(0x20);
      row.count++;
      s.cellDepth++;
      frame.mark = s.pendingOpen.len;
      frame.flags |= F_CELL;
      frame.parent = k;
      return;
    }
  }
}

function onEndTag(s: State, tag: number): void {
  if (tag === T_HTML || tag === T_BODY) return;
  if (tag === T_BR) {
    if (visible(s)) openVoid(s, T_BR);
    return;
  }
  if (tag === T_P && s.depth > 0) {
    // </p> closes only a <p> that is still open in its block.
    const k = findFrame(s, s.depth, T_P, T_P, T_DIV, T_LI);
    if (k >= 0) popTo(s, k);
    return;
  }
  if (tag === T_OTHER) {
    // Unknown elements close only themselves, so that a stray end tag can't close a known element.
    if (s.depth > 0 && s.stack[s.depth - 1].tag === T_OTHER) popTo(s, s.depth - 1);
    return;
  }
  let k = s.depth - 1;
  while (k >= 0 && s.stack[k].tag !== tag) k--;
  if (k >= 0) popTo(s, k);
}

function closeFrame(s: State, frame: Frame): void {
  const f = frame.flags;
  if ((f & F_EMIT) !== 0) closeEffects(s, frame);
  if ((f & F_SKIP) !== 0) s.skipOpen--;
  if ((f & F_ROOT) !== 0) s.rootOpen--;
}

function closeEffects(s: State, frame: Frame): void {
  const f = frame.flags;
  const tag = frame.tag;
  if ((f & F_HEADING) !== 0) {
    closeMarker(s, frame);
    s.headingOpen--;
    requestBreak(s, 2);
    return;
  }
  if (isHeading(tag)) {
    requestBreak(s, 2);
    return;
  }
  const n = blockBreak(tag);
  if (n > 0) {
    requestBreak(s, n);
    return;
  }
  if ((f & F_PRE) !== 0) {
    if ((f & F_INNER_PRE) !== 0) {
      s.preDepth--;
      return;
    }
    if (!s.atLineStart) s.out.push(0x0a);
    writePrefix(s);
    s.out.pushAscii("```");
    s.atLineStart = false;
    s.preDepth--;
    s.preStart = false;
    requestBreak(s, 2);
    return;
  }
  if (tag === T_STRONG || tag === T_B) {
    if ((f & F_COUNTED) !== 0) s.boldOpen--;
    if ((f & F_MARK) !== 0 && closeMarker(s, frame)) s.out.pushAscii("**");
    return;
  }
  if (tag === T_EM || tag === T_I) {
    if ((f & F_COUNTED) !== 0) s.italicOpen--;
    if ((f & F_MARK) !== 0 && closeMarker(s, frame)) s.out.pushAscii("*");
    return;
  }
  if (tag === T_CODE || tag === T_KBD || tag === T_SAMP || tag === T_TT) {
    if ((f & F_COUNTED) !== 0) s.codeOpen--;
    if ((f & F_MARK) !== 0 && closeMarker(s, frame)) s.out.pushAscii("`");
    return;
  }
  if ((f & F_MARK) !== 0) {
    if (closeMarker(s, frame)) s.out.pushAscii("~~");
    return;
  }
  if ((f & F_LINK) !== 0) {
    if (closeMarker(s, frame)) {
      s.out.pushAscii("](");
      writeUrl(s, frame.start, frame.end);
      s.out.push(0x29);
    }
    return;
  }
  if ((f & F_QUOTE) !== 0) {
    s.quoteDepth--;
    requestBreak(s, 2);
    return;
  }
  if ((f & F_LIST) !== 0) {
    s.listDepth--;
    requestBreak(s, s.listDepth === 0 ? 2 : 1);
    return;
  }
  if ((f & F_ITEM) !== 0) {
    closeMarker(s, frame);
    s.itemPending = false;
    requestBreak(s, 1);
    return;
  }
  if ((f & F_CELL) !== 0) {
    s.spacePending = false;
    s.pendingOpen.truncate(frame.mark);
    s.out.pushAscii(" |");
    s.cellDepth--;
    return;
  }
  if ((f & F_ROW) !== 0) {
    const table = s.stack[frame.parent];
    if (frame.count > 0) {
      if (table.count === 0) {
        s.out.push(0x0a);
        writePrefix(s);
        s.out.push(0x7c);
        for (let k = 0; k < frame.count; k++) s.out.pushAscii(" --- |");
      }
      table.count++;
    }
    requestBreak(s, 1);
    return;
  }
  if (tag === T_TABLE || tag === T_TR) {
    requestBreak(s, tag === T_TABLE ? 2 : 1);
    return;
  }
}

/** Converts with one mode. */
function convert(input: Uint8Array, base: Uint8Array, mode: number, mainOnly: boolean): Bytes {
  const s = new State(input, base, mode, mainOnly);
  walk(s, 1);
  walk(s, 2);
  popTo(s, 0);
  // Trim trailing whitespace, and end with one newline.
  const out = s.out;
  while (out.len > 0 && isSpace(out.data[out.len - 1])) out.truncate(out.len - 1);
  if (out.len > 0) out.push(0x0a);
  return out;
}

/** Chooses the mode from the counts of <main> and <article>. */
export function chooseMode(input: Uint8Array, mainOnly: boolean): number {
  if (!mainOnly) return MODE_BODY;
  const s = new State(input, new Uint8Array(0), MODE_BODY, mainOnly);
  walk(s, 1);
  if (s.articles === 1) return MODE_ARTICLE;
  if (s.mains > 0) return MODE_MAIN;
  if (s.articles > 0) return MODE_ARTICLE;
  return MODE_BODY;
}

/**
 * Converts an HTML document to Markdown. `base` is the document's URL, against which links resolve. With `mainOnly`,
 * the result leaves out navigation, footers and other boilerplate.
 */
export function htmlToMarkdown(input: Uint8Array, base: Uint8Array, mainOnly: boolean): Uint8Array {
  const mode = chooseMode(input, mainOnly);
  let out = convert(input, base, mode, mainOnly);
  if (mode !== MODE_BODY && out.len < FALLBACK_BYTES) out = convert(input, base, MODE_BODY, mainOnly);
  return out.bytes();
}
