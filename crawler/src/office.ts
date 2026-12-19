// Word (.docx), Excel (.xlsx) and PowerPoint (.pptx) to Markdown. All three
// are ZIP archives of XML, so this file holds a small ZIP reader, a small XML
// tree builder and one converter per format. Legacy binary formats (.doc,
// .xls, .ppt) are not supported.

import { inflateRawSync } from "node:zlib";

export class OfficeError extends Error {}

const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const MAX_ENTRIES = 20_000;

// ---------------------------------------------------------------- ZIP

export interface Zip {
  names: string[];
  read(name: string): Uint8Array | undefined;
  text(name: string): string | undefined;
}

export function openZip(data: Uint8Array): Zip {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u16 = (o: number) => dv.getUint16(o, true);
  const u32 = (o: number) => dv.getUint32(o, true);
  let eocd = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 22 - 65535); i--) {
    if (u32(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new OfficeError("not a ZIP archive");
  const count = u16(eocd + 10);
  let at = u32(eocd + 16);
  if (count > MAX_ENTRIES) throw new OfficeError("too many entries in archive");
  const entries = new Map<string, { method: number; size: number; csize: number; offset: number }>();
  for (let n = 0; n < count; n++) {
    if (at + 46 > data.length || u32(at) !== 0x02014b50) throw new OfficeError("damaged ZIP directory");
    const method = u16(at + 10);
    const csize = u32(at + 20);
    const size = u32(at + 24);
    const nameLen = u16(at + 28);
    const extraLen = u16(at + 30);
    const commentLen = u16(at + 32);
    const offset = u32(at + 42);
    const name = new TextDecoder().decode(data.subarray(at + 46, at + 46 + nameLen));
    entries.set(name, { method, size, csize, offset });
    at += 46 + nameLen + extraLen + commentLen;
  }
  let total = 0;
  const read = (name: string): Uint8Array | undefined => {
    const e = entries.get(name);
    if (!e) return undefined;
    if (e.offset + 30 > data.length || u32(e.offset) !== 0x04034b50) throw new OfficeError(`damaged entry ${name}`);
    const start = e.offset + 30 + u16(e.offset + 26) + u16(e.offset + 28);
    const raw = data.subarray(start, start + e.csize);
    if (e.size > MAX_ENTRY_BYTES) throw new OfficeError(`entry ${name} is too large`);
    let out: Uint8Array;
    if (e.method === 0) out = raw;
    else if (e.method === 8) {
      try {
        out = inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES });
      } catch {
        throw new OfficeError(`cannot decompress ${name}`);
      }
    } else throw new OfficeError(`unsupported compression method ${e.method}`);
    // Count what was actually produced; the header's size can lie.
    total += out.length;
    if (total > MAX_TOTAL_BYTES) throw new OfficeError("archive expands to too much data");
    return out;
  };
  return {
    names: [...entries.keys()],
    read,
    text: (name) => {
      const b = read(name);
      return b && new TextDecoder("utf-8").decode(b);
    },
  };
}

// ---------------------------------------------------------------- XML

export interface Node {
  name: string; // qualified name, e.g. "w:p"
  attrs: Record<string, string>;
  children: (Node | string)[];
}

function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k === "amp") return "&";
    if (k === "lt") return "<";
    if (k === "gt") return ">";
    if (k === "quot") return '"';
    if (k === "apos") return "'";
    const cp = k.startsWith("#x") ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
  });
}

// A single left-to-right pass: every search starts where the last one ended
// and an unterminated construct ends the parse, so the time is linear in the
// input even for hostile documents.
export function parseXml(xml: string): Node {
  const root: Node = { name: "#root", attrs: {}, children: [] };
  const stack: Node[] = [root];
  const top = () => stack[stack.length - 1];
  const n = xml.length;
  let i = 0;
  while (i < n) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) {
      top().children.push(decodeXml(xml.slice(i)));
      break;
    }
    if (lt > i) top().children.push(decodeXml(xml.slice(i, lt)));
    if (xml.startsWith("<![CDATA[", lt)) {
      const e = xml.indexOf("]]>", lt + 9);
      if (e < 0) break;
      top().children.push(xml.slice(lt + 9, e));
      i = e + 3;
      continue;
    }
    if (xml.startsWith("<!--", lt)) {
      const e = xml.indexOf("-->", lt + 4);
      if (e < 0) break;
      i = e + 3;
      continue;
    }
    if (xml[lt + 1] === "?" || xml[lt + 1] === "!") {
      const e = xml.indexOf(">", lt + 2);
      if (e < 0) break;
      i = e + 1;
      continue;
    }
    // A start or end tag: find its closing '>' outside quotes.
    let j = lt + 1;
    let quote = "";
    while (j < n) {
      const c = xml[j];
      if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
      j++;
    }
    if (j >= n) break; // unterminated tag: ignore the rest
    const inner = xml.slice(lt + 1, j);
    i = j + 1;
    if (inner.startsWith("/")) {
      const name = inner.slice(1).trim();
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name === name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    const selfClosing = inner.endsWith("/");
    const body = selfClosing ? inner.slice(0, -1) : inner;
    const m = /^([\w:.-]+)/.exec(body);
    if (!m) continue;
    const attrs: Record<string, string> = {};
    for (const a of body.slice(m[1].length).matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decodeXml(a[2] ?? a[3] ?? "");
    const node: Node = { name: m[1], attrs, children: [] };
    top().children.push(node);
    if (!selfClosing) stack.push(node);
  }
  return root;
}

const local = (n: string) => n.slice(n.indexOf(":") + 1);
const kids = (n: Node) => n.children.filter((c): c is Node => typeof c !== "string");
function child(n: Node | undefined, name: string): Node | undefined {
  return n && kids(n).find((c) => local(c.name) === name);
}
function all(n: Node, name: string, out: Node[] = []): Node[] {
  for (const c of kids(n)) {
    if (local(c.name) === name) out.push(c);
    else all(c, name, out);
  }
  return out;
}
function attr(n: Node | undefined, name: string): string | undefined {
  if (!n) return undefined;
  for (const [k, v] of Object.entries(n.attrs)) if (local(k) === name) return v;
  return undefined;
}

// A relationship id: the namespaced r:id, not a plain id attribute beside it.
function relId(n: Node): string {
  for (const [k, v] of Object.entries(n.attrs)) if (k.includes(":") && local(k) === "id") return v;
  return "";
}

function rels(zip: Zip, path: string): Map<string, { target: string; external: boolean }> {
  const out = new Map<string, { target: string; external: boolean }>();
  const slash = path.lastIndexOf("/");
  const relPath = `${path.slice(0, slash + 1)}_rels/${path.slice(slash + 1)}.rels`;
  const xml = zip.text(relPath);
  if (!xml) return out;
  const dir = path.slice(0, slash + 1);
  for (const r of all(parseXml(xml), "Relationship")) {
    const id = r.attrs.Id;
    const target = r.attrs.Target ?? "";
    const external = r.attrs.TargetMode === "External";
    if (!id) continue;
    out.set(id, { target: external ? target : resolvePath(dir, target), external });
  }
  return out;
}

function resolvePath(dir: string, target: string): string {
  const parts = (target.startsWith("/") ? target.slice(1) : dir + target).split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p !== "." && p !== "") out.push(p);
  }
  return out.join("/");
}

function escapeCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, "<br>").trim();
}

function table(rows: string[][]): string {
  const width = Math.max(0, ...rows.map((r) => r.length));
  if (!width) return "";
  const pad = (r: string[]) => [...r, ...Array(width - r.length).fill("")].map(escapeCell);
  const [head, ...body] = rows.map(pad);
  return [`| ${head.join(" | ")} |`, `|${" --- |".repeat(width)}`, ...body.map((r) => `| ${r.join(" | ")} |`)].join("\n");
}

function coreTitle(zip: Zip): string | undefined {
  const xml = zip.text("docProps/core.xml");
  if (!xml) return undefined;
  const t = child(child(parseXml(xml), "coreProperties"), "title");
  const s = t ? textOf(t).trim() : "";
  return s || undefined;
}

function textOf(n: Node): string {
  return n.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
}

// ---------------------------------------------------------------- Word

function docx(zip: Zip): string {
  const docXml = zip.text("word/document.xml");
  if (!docXml) throw new OfficeError("missing word/document.xml");
  const links = rels(zip, "word/document.xml");

  const headingOf = new Map<string, number>();
  const styleNum = new Map<string, { numId: string; ilvl: number }>();
  const stylesXml = zip.text("word/styles.xml");
  if (stylesXml) {
    for (const s of all(parseXml(stylesXml), "style")) {
      const id = attr(s, "styleId");
      const name = (attr(child(s, "name"), "val") ?? "").toLowerCase();
      const m = /^heading\s*([1-6])$/.exec(name);
      const sNum = child(child(s, "pPr"), "numPr");
      if (id && sNum) styleNum.set(id, { numId: attr(child(sNum, "numId"), "val") ?? "", ilvl: Number(attr(child(sNum, "ilvl"), "val") ?? 0) });
      if (id && m) headingOf.set(id, Number(m[1]));
      else if (id && name === "title") headingOf.set(id, 1);
    }
  }

  // numId -> level -> ordered?
  const ordered = new Map<string, Map<number, boolean>>();
  const numXml = zip.text("word/numbering.xml");
  if (numXml) {
    const tree = parseXml(numXml);
    const abstract = new Map<string, Map<number, boolean>>();
    for (const a of all(tree, "abstractNum")) {
      const lv = new Map<number, boolean>();
      for (const l of all(a, "lvl")) lv.set(Number(attr(l, "ilvl") ?? 0), (attr(child(l, "numFmt"), "val") ?? "bullet") !== "bullet");
      abstract.set(attr(a, "abstractNumId") ?? "", lv);
    }
    for (const n of all(tree, "num")) {
      const lv = abstract.get(attr(child(n, "abstractNumId"), "val") ?? "");
      if (lv) ordered.set(attr(n, "numId") ?? "", lv);
    }
  }

  const runs = (p: Node): string => {
    let out = "";
    for (const c of kids(p)) {
      const ln = local(c.name);
      if (ln === "r") {
        let t = "";
        for (const x of kids(c)) {
          const xn = local(x.name);
          if (xn === "t") t += textOf(x);
          else if (xn === "tab") t += "\t";
          else if (xn === "br" || xn === "cr") t += "\n";
        }
        const rPr = child(c, "rPr");
        const on = (name: string) => {
          const n = child(rPr, name);
          return !!n && !["0", "false", "none"].includes(attr(n, "val") ?? "");
        };
        if (t.trim()) {
          const lead = t.match(/^\s*/)![0];
          const trail = t.match(/\s*$/)![0];
          let core = t.trim();
          if (on("b") && on("i")) core = `***${core}***`;
          else if (on("b")) core = `**${core}**`;
          else if (on("i")) core = `*${core}*`;
          t = lead + core + trail;
        }
        out += t;
      } else if (ln === "hyperlink") {
        const inner = runs(c);
        const rel = links.get(relId(c));
        const anchor = attr(c, "anchor");
        out += rel?.external && inner.trim() ? `[${inner.trim()}](${rel.target}${anchor ? "#" + anchor : ""})` : inner;
      } else if (ln === "smartTag" || ln === "ins" || ln === "sdt" || ln === "sdtContent" || ln === "fldSimple") {
        out += runs(c);
      }
    }
    return out;
  };

  const blocks: string[] = [];
  const counters = new Map<string, number>();
  const paragraph = (p: Node) => {
    const pPr = child(p, "pPr");
    const style = attr(child(pPr, "pStyle"), "val") ?? "";
    const text = runs(p).replace(/[ \t]+/g, " ").trim();
    if (!text) return;
    const level = headingOf.get(style) ?? (/^heading([1-6])$/i.exec(style) ? Number(style.slice(7)) : 0);
    const numPr = child(pPr, "numPr");
    const fromStyle = styleNum.get(style);
    const list = numPr
      ? { numId: attr(child(numPr, "numId"), "val") ?? fromStyle?.numId ?? "", ilvl: Number(attr(child(numPr, "ilvl"), "val") ?? fromStyle?.ilvl ?? 0) }
      : fromStyle;
    if (level) {
      blocks.push(`${"#".repeat(level)} ${text.replace(/\n/g, " ")}`);
    } else if (list && list.numId !== "0") {
      const { ilvl, numId } = list;
      const isOrdered = ordered.get(numId)?.get(ilvl) ?? false;
      const key = `${numId}:${ilvl}`;
      const n = (counters.get(key) ?? 0) + 1;
      counters.set(key, n);
      for (const k of [...counters.keys()]) if (k.startsWith(numId + ":") && Number(k.split(":")[1]) > ilvl) counters.delete(k);
      const item = `${"  ".repeat(Math.min(ilvl, 8))}${isOrdered ? `${n}.` : "-"} ${text.replace(/\n/g, " ")}`;
      const prev = blocks[blocks.length - 1];
      if (prev !== undefined && /^\s*(?:-|\d+\.) /.test(prev.split("\n").pop()!)) blocks[blocks.length - 1] = prev + "\n" + item;
      else blocks.push(item);
    } else {
      blocks.push(text.replace(/\n/g, "  \n"));
    }
  };
  const tbl = (t: Node) => {
    const rows = all(t, "tr").map((tr) =>
      kids(tr)
        .filter((c) => local(c.name) === "tc")
        .map((tc) => all(tc, "p").map((p) => runs(p).trim()).filter(Boolean).join("\n")),
    );
    const md = table(rows);
    if (md) blocks.push(md);
  };
  const body = child(child(parseXml(docXml), "document"), "body");
  const walk = (n: Node | undefined) => {
    if (!n) return;
    for (const c of kids(n)) {
      const ln = local(c.name);
      if (ln === "p") paragraph(c);
      else if (ln === "tbl") tbl(c);
      else if (ln === "sdt" || ln === "sdtContent" || ln === "customXml") walk(c);
    }
  };
  walk(body);
  return blocks.join("\n\n");
}

// ---------------------------------------------------------------- Excel

const MAX_ROWS = 10_000;
const MAX_COLS = 200;

function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, "").toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function xlsx(zip: Zip): string {
  const wbXml = zip.text("xl/workbook.xml");
  if (!wbXml) throw new OfficeError("missing xl/workbook.xml");
  const wbRels = rels(zip, "xl/workbook.xml");
  const shared: string[] = [];
  const ssXml = zip.text("xl/sharedStrings.xml");
  if (ssXml) for (const si of all(parseXml(ssXml), "si")) shared.push(all(si, "t").map(textOf).join(""));

  const out: string[] = [];
  for (const sheet of all(parseXml(wbXml), "sheet")) {
    const name = sheet.attrs.name ?? "Sheet";
    const target = wbRels.get(relId(sheet))?.target;
    const xml = target && zip.text(target);
    if (!xml) continue;
    const grid: string[][] = [];
    let truncated = false;
    for (const row of all(parseXml(xml), "row")) {
      const r = Number(row.attrs.r ?? grid.length + 1) - 1;
      if (r >= MAX_ROWS) {
        truncated = true;
        break;
      }
      const cells: string[] = [];
      let next = 0;
      for (const c of kids(row).filter((x) => local(x.name) === "c")) {
        const col = c.attrs.r ? columnIndex(c.attrs.r) : next;
        next = col + 1;
        if (col < 0 || col >= MAX_COLS) continue;
        const t = c.attrs.t ?? "n";
        const v = child(c, "v");
        let s = "";
        if (t === "s") s = shared[Number(v ? textOf(v) : -1)] ?? "";
        else if (t === "inlineStr") s = all(c, "t").map(textOf).join("");
        else if (t === "b") s = v && textOf(v) === "1" ? "TRUE" : "FALSE";
        else s = v ? textOf(v) : "";
        cells[col] = s;
      }
      grid[r] = Array.from(cells, (x) => x ?? "");
    }
    const rows = Array.from(grid, (x) => x ?? []);
    while (rows.length && rows[rows.length - 1].every((x) => !x)) rows.pop();
    while (rows.length && rows[0].every((x) => !x)) rows.shift();
    out.push(`## ${name}\n\n${rows.length ? table(rows) : "(empty)"}${truncated ? `\n\n(first ${MAX_ROWS} rows only)` : ""}`);
  }
  return out.join("\n\n");
}

// ---------------------------------------------------------------- PowerPoint

function pptx(zip: Zip): string {
  const presXml = zip.text("ppt/presentation.xml");
  if (!presXml) throw new OfficeError("missing ppt/presentation.xml");
  const presRels = rels(zip, "ppt/presentation.xml");
  const out: string[] = [];
  const slides = all(parseXml(presXml), "sldId");
  slides.forEach((s, i) => {
    const path = presRels.get(relId(s))?.target;
    const xml = path && zip.text(path);
    if (!xml) return;
    const tree = parseXml(xml);
    let title = "";
    const lines: string[] = [];
    for (const sp of all(tree, "sp")) {
      const ph = all(sp, "ph")[0];
      const isTitle = !!ph && /^(title|ctrTitle)$/.test(ph.attrs.type ?? "");
      const body = all(sp, "txBody")[0];
      if (!body) continue;
      const paras = all(body, "p")
        .map((p) => ({ lvl: Number(attr(child(p, "pPr"), "lvl") ?? 0), text: all(p, "t").map(textOf).join("").trim() }))
        .filter((p) => p.text);
      if (isTitle && !title) {
        title = paras.map((p) => p.text).join(" ");
        continue;
      }
      const bullet = !ph || /^(body|obj)?$/.test(ph.attrs.type ?? "") ? paras.length > 1 : false;
      for (const p of paras) lines.push(bullet ? `${"  ".repeat(Math.min(p.lvl, 8))}- ${p.text}` : p.text);
    }
    for (const t of all(tree, "tbl")) {
      const rows = all(t, "tr").map((tr) => all(tr, "tc").map((tc) => all(tc, "t").map(textOf).join(" ").trim()));
      const md = table(rows);
      if (md) lines.push(md);
    }
    const notesPath = rels(zip, path).values();
    let notes = "";
    for (const r of notesPath) {
      if (!/notesSlide/.test(r.target)) continue;
      const nx = zip.text(r.target);
      if (!nx) continue;
      const nt = parseXml(nx);
      notes = all(nt, "sp")
        .filter((sp) => (all(sp, "ph")[0]?.attrs.type ?? "") === "body")
        .flatMap((sp) => all(sp, "p").map((p) => all(p, "t").map(textOf).join("").trim()))
        .filter(Boolean)
        .join(" ");
    }
    const head = `## Slide ${i + 1}${title ? `: ${title}` : ""}`;
    out.push([head, lines.join("\n"), notes ? `> Notes: ${notes}` : ""].filter(Boolean).join("\n\n"));
  });
  return out.join("\n\n");
}

// ---------------------------------------------------------------- entry

export type OfficeKind = "docx" | "xlsx" | "pptx";

const MIME: Record<OfficeKind, RegExp> = {
  docx: /wordprocessingml/i,
  xlsx: /spreadsheetml/i,
  pptx: /presentationml/i,
};

/** The Office format of a response, from its content type or, for a ZIP body, its contents. */
export function officeKind(bytes: Uint8Array, contentType: string): OfficeKind | null {
  for (const k of Object.keys(MIME) as OfficeKind[]) if (MIME[k].test(contentType)) return k;
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) return null;
  try {
    const names = new Set(openZip(bytes).names);
    if (names.has("word/document.xml")) return "docx";
    if (names.has("xl/workbook.xml")) return "xlsx";
    if (names.has("ppt/presentation.xml")) return "pptx";
  } catch {
    return null;
  }
  return null;
}

export function officeToMarkdown(bytes: Uint8Array, kind: OfficeKind): { markdown: string; title?: string } {
  const zip = openZip(bytes);
  const body = kind === "docx" ? docx(zip) : kind === "xlsx" ? xlsx(zip) : pptx(zip);
  return { markdown: body.trim() + "\n", title: coreTitle(zip) };
}
